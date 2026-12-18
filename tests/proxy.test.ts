import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SieveCache, StatsTracker } from "../src/cache.js";
import { loadMcpConfig } from "../src/config.js";
import { processDownstreamResult } from "../src/proxy.js";
import { handleSieveGrep, handleSieveSlice } from "../src/tools/grep.js";
import { handleSieveQuery } from "../src/tools/query.js";
import { handleSieveRaw } from "../src/tools/raw.js";
import { handleSieveStats } from "../src/tools/stats.js";

describe("loadMcpConfig", () => {
  it("fails loudly when a server entry uses url (remote HTTP/SSE)", () => {
    const dir = mkdtempSync(join(tmpdir(), "mcp-siphon-cfg-"));
    try {
      const cfgPath = join(dir, "mcp.json");
      writeFileSync(
        cfgPath,
        JSON.stringify({
          mcpServers: {
            remote: { url: "https://example.com/mcp" },
          },
        })
      );
      expect(() => loadMcpConfig(cfgPath)).toThrow(/not supported yet/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("SieveCache", () => {
  it("refreshes sliding TTL on hit and expires when idle", () => {
    let clock = 1000;
    const cache = new SieveCache(5000, 10, () => clock);
    const entry = cache.set({
      toolName: "github__list_issues",
      rawText: "{}",
      parsedJson: {},
      isJson: true,
      rawTokens: 3000,
      summaryTokens: 100,
    });
    expect(entry).not.toBeNull();

    clock += 4000; // t=5000, still alive -> refreshes to t=10000
    expect(cache.get(entry!.id).status).toBe("hit");

    clock += 4000; // t=9000, still alive because of sliding TTL!
    expect(cache.get(entry!.id).status).toBe("hit");

    clock += 6000; // t=15000, idle > 5000 -> expired
    expect(cache.get(entry!.id).status).toBe("expired");
  });

  it("evicts least-recently-used entry when maxEntries or maxBytes is exceeded", () => {
    const cacheByCount = new SieveCache(60000, 2);
    const a = cacheByCount.set({
      toolName: "t",
      rawText: "a",
      isJson: false,
      rawTokens: 100,
      summaryTokens: 10,
    });
    const b = cacheByCount.set({
      toolName: "t",
      rawText: "b",
      isJson: false,
      rawTokens: 100,
      summaryTokens: 10,
    });
    expect(cacheByCount.get(a!.id).status).toBe("hit");
    cacheByCount.set({
      toolName: "t",
      rawText: "c",
      isJson: false,
      rawTokens: 100,
      summaryTokens: 10,
    });
    expect(cacheByCount.get(a!.id).status).toBe("hit");
    expect(cacheByCount.get(b!.id).status).toBe("missing");

    // Byte bound eviction
    const cacheByBytes = new SieveCache(60000, 100, undefined, 25);
    const first = cacheByBytes.set({
      toolName: "t",
      rawText: "123456789012345", // 15 bytes
      isJson: false,
      rawTokens: 100,
      summaryTokens: 10,
    });
    cacheByBytes.set({
      toolName: "t",
      rawText: "abcdefghijklmno", // 15 bytes -> 30 > 25, evicts first
      isJson: false,
      rawTokens: 100,
      summaryTokens: 10,
    });
    expect(cacheByBytes.get(first!.id).status).toBe("missing");
    expect(cacheByBytes.totalBytes).toBeLessThanOrEqual(25);

    // Rejects single entry larger than maxBytes without emitting a dead cache ID
    expect(
      cacheByBytes.set({
        toolName: "t",
        rawText: "x".repeat(50),
        isJson: false,
        rawTokens: 100,
        summaryTokens: 10,
      })
    ).toBeNull();
  });

  it("passes through instead of returning a dead cache ID when payload exceeds maxBytes", () => {
    const tinyCache = new SieveCache(60000, 10, undefined, 100);
    const stats = new StatsTracker();
    const bigText = "x".repeat(500);

    const res = processDownstreamResult({
      toolName: "test__huge",
      result: { content: [{ type: "text", text: bigText }] },
      cache: tinyCache,
      stats,
      tokenThreshold: 10,
      ttlMinutes: 30,
    });

    expect(res.content[0]).toEqual({ type: "text", text: bigText });
    expect(tinyCache.size).toBe(0);
  });
});

describe("processDownstreamResult & helper tools", () => {
  it("passes through small text, errors, non-text content, and structuredContent", () => {
    const cache = new SieveCache(60000, 10);
    const stats = new StatsTracker();

    const small = processDownstreamResult({
      toolName: "test__ping",
      result: { content: [{ type: "text", text: "pong" }] },
      cache,
      stats,
      tokenThreshold: 2000,
      ttlMinutes: 30,
    });
    expect(small.content[0]).toEqual({ type: "text", text: "pong" });
    expect(cache.size).toBe(0);

    const errRes = processDownstreamResult({
      toolName: "test__fail",
      result: {
        isError: true,
        content: [{ type: "text", text: "x".repeat(20000) }],
      },
      cache,
      stats,
      tokenThreshold: 100,
      ttlMinutes: 30,
    });
    expect(errRes.isError).toBe(true);
    expect(cache.size).toBe(0);

    const imgRes = processDownstreamResult({
      toolName: "test__img",
      result: {
        content: [{ type: "image", data: "abc", mimeType: "image/png" }],
      },
      cache,
      stats,
      tokenThreshold: 10,
      ttlMinutes: 30,
    });
    expect(imgRes.content[0].type).toBe("image");

    const structuredRes = processDownstreamResult({
      toolName: "test__structured",
      result: {
        content: [{ type: "text", text: "x".repeat(20000) }],
        structuredContent: { items: Array.from({ length: 100 }, (_, i) => i) },
      },
      cache,
      stats,
      tokenThreshold: 100,
      ttlMinutes: 30,
    });
    expect(structuredRes.structuredContent).toBeDefined();
    expect(cache.size).toBe(0);
  });

  it("checks total tokens across multiple text blocks", () => {
    const cache = new SieveCache(60000, 10);
    const stats = new StatsTracker();

    // 5 blocks of 1200 chars (~300 tokens each) = ~1500 tokens > 1000 threshold
    const multiBlock = processDownstreamResult({
      toolName: "test__multi",
      result: {
        content: Array.from({ length: 5 }, (_, i) => ({
          type: "text" as const,
          text: `Block ${i}: ` + "a".repeat(1200),
        })),
      },
      cache,
      stats,
      tokenThreshold: 1000,
      ttlMinutes: 30,
    });

    expect(multiBlock.content).toHaveLength(1);
    const text =
      multiBlock.content[0].type === "text" ? multiBlock.content[0].text : "";
    expect(text).toContain("[mcp-siphon] Output sieved");
  });

  it("sieves minified JSON and supports sieve_query, sieve_grep, sieve_slice, sieve_stats", async () => {
    const cache = new SieveCache(60000, 10);
    const stats = new StatsTracker();

    const payload = Array.from({ length: 50 }, (_, i) => ({
      id: i + 1,
      title: `Bug ${i + 1}`,
      state: i % 2 === 0 ? "open" : "closed",
      body: "Detailed description ".repeat(20),
    }));

    // Minified single-line JSON
    const sieved = processDownstreamResult({
      toolName: "github__list_issues",
      result: {
        content: [{ type: "text", text: JSON.stringify(payload) }],
      },
      cache,
      stats,
      tokenThreshold: 500,
      ttlMinutes: 30,
    });

    const summaryText =
      sieved.content[0].type === "text" ? sieved.content[0].text : "";
    expect(summaryText).toContain("[mcp-siphon] Output sieved");
    const match = summaryText.match(/Cached as (out_[0-9a-f]+)/);
    expect(match).not.toBeNull();
    const cacheId = match![1];

    // Valid JMESPath
    const qRes = await handleSieveQuery(
      { id: cacheId, expr: "[?state=='open'] | [0:2].title" },
      cache,
      stats,
      2000
    );
    expect(qRes.isError).toBeUndefined();
    expect(JSON.parse(qRes.text)).toEqual(["Bug 1", "Bug 3"]);

    // Bad JMESPath
    const badQ = await handleSieveQuery(
      { id: cacheId, expr: "[?state==" },
      cache,
      stats,
      2000
    );
    expect(badQ.isError).toBe(true);
    expect(badQ.text).toContain("Invalid JMESPath");

    // Grep on minified JSON still works cleanly because grepText is pretty-printed
    const gRes = await handleSieveGrep(
      { id: cacheId, pattern: "Bug 10", context_lines: 1 },
      cache,
      stats,
      2000
    );
    expect(gRes.text).toContain("Bug 10");
    expect(gRes.text).toContain(">L");

    // Invalid regex fallback
    const badRegexRes = await handleSieveGrep(
      { id: cacheId, pattern: "[unclosed" },
      cache,
      stats,
      2000
    );
    expect(badRegexRes.isError).toBeUndefined();

    // Slice
    const sRes = handleSieveSlice(
      { id: cacheId, start: 1, end: 5 },
      cache,
      stats,
      2000
    );
    expect(sRes.text).toContain("Lines 1–5");

    // Stats (gross & net)
    const statsRes = handleSieveStats(cache, stats);
    expect(statsRes.text).toContain("Gross tokens saved:");
    expect(statsRes.text).toContain("Net tokens saved:");
  });

  it("aborts evil ReDoS regexes in a worker without freezing the event loop", async () => {
    const cache = new SieveCache(60000, 10);
    const stats = new StatsTracker();
    const entry = cache.set({
      toolName: "t",
      rawText: "a".repeat(40) + "!",
      isJson: false,
      rawTokens: 5000,
      summaryTokens: 200,
    });

    const start = Date.now();
    const res = await handleSieveGrep(
      { id: entry!.id, pattern: "(a+)+$" },
      cache,
      stats,
      2000,
      150
    );
    const elapsed = Date.now() - start;

    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/aborted|timed out/i);
    expect(elapsed).toBeLessThan(1500);
  });

  it("caps oversized helper tool outputs", async () => {
    const cache = new SieveCache(60000, 10);
    const stats = new StatsTracker();
    const entry = cache.set({
      toolName: "t",
      rawText: JSON.stringify(Array.from({ length: 500 }, (_, i) => ({ i }))),
      parsedJson: Array.from({ length: 500 }, (_, i) => ({ i })),
      isJson: true,
      rawTokens: 5000,
      summaryTokens: 200,
    });

    const qRes = await handleSieveQuery(
      { id: entry!.id, expr: "[]" },
      cache,
      stats,
      100
    );
    expect(qRes.text).toContain("Helper output truncated");
  });

  it("reports negative net token savings honestly when helper queries exceed savings", () => {
    const stats = new StatsTracker();
    stats.recordSieved(1000, 400);
    stats.recordHelperCall(800);
    const snap = stats.snapshot(1, 4000);
    expect(snap.grossTokensSaved).toBe(600);
    expect(snap.netTokensSaved).toBe(-200);
  });

  it("supports --passthrough patterns and sieve_raw escape hatch", () => {
    const cache = new SieveCache(60000, 10);
    const stats = new StatsTracker();

    // Passthrough wildcard skips sieving even when oversized
    const passed = processDownstreamResult({
      toolName: "fs__read_text_file",
      result: { content: [{ type: "text", text: "line\n".repeat(1000) }] },
      cache,
      stats,
      tokenThreshold: 100,
      ttlMinutes: 30,
      passthroughPatterns: ["fs__read_*"],
    });
    expect(passed.content[0].type).toBe("text");
    expect(
      passed.content[0].type === "text" ? passed.content[0].text : ""
    ).not.toContain("[mcp-siphon] Output sieved");
    expect(cache.size).toBe(0);

    // sieve_raw returns full cached text (and caps if over maxRawTokens)
    const entry = cache.set({
      toolName: "github__get_issue",
      rawText: "full-raw-payload",
      isJson: false,
      rawTokens: 5000,
      summaryTokens: 100,
    });
    const rawOk = handleSieveRaw({ id: entry!.id }, cache, stats, 16000);
    expect(rawOk.isError).toBeUndefined();
    expect(rawOk.text).toBe("full-raw-payload");
  });
});
