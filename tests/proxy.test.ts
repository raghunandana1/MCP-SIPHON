import { describe, expect, it } from "vitest";
import { SieveCache, StatsTracker } from "../src/cache.js";
import { processDownstreamResult } from "../src/proxy.js";
import { handleSieveGrep, handleSieveSlice } from "../src/tools/grep.js";
import { handleSieveQuery } from "../src/tools/query.js";
import { handleSieveStats } from "../src/tools/stats.js";

describe("SieveCache", () => {
  it("returns expired status after TTL elapses", () => {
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

    expect(cache.get(entry.id).status).toBe("hit");
    clock += 6000;
    expect(cache.get(entry.id).status).toBe("expired");
  });

  it("evicts least-recently-used entry when full", () => {
    const cache = new SieveCache(60000, 2);
    const a = cache.set({
      toolName: "t",
      rawText: "a",
      isJson: false,
      rawTokens: 100,
      summaryTokens: 10,
    });
    const b = cache.set({
      toolName: "t",
      rawText: "b",
      isJson: false,
      rawTokens: 100,
      summaryTokens: 10,
    });
    // Touch `a` so `b` becomes LRU
    expect(cache.get(a.id).status).toBe("hit");
    cache.set({
      toolName: "t",
      rawText: "c",
      isJson: false,
      rawTokens: 100,
      summaryTokens: 10,
    });

    expect(cache.get(a.id).status).toBe("hit");
    expect(cache.get(b.id).status).toBe("missing");
  });
});

describe("processDownstreamResult & helper tools", () => {
  it("passes through small text, errors, and non-text content", () => {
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
  });

  it("sieves oversized JSON and supports sieve_query, sieve_grep, sieve_slice, sieve_stats", () => {
    const cache = new SieveCache(60000, 10);
    const stats = new StatsTracker();

    const payload = Array.from({ length: 50 }, (_, i) => ({
      id: i + 1,
      title: `Bug ${i + 1}`,
      state: i % 2 === 0 ? "open" : "closed",
      body: "Detailed description ".repeat(20),
    }));

    const sieved = processDownstreamResult({
      toolName: "github__list_issues",
      result: {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
      },
      cache,
      stats,
      tokenThreshold: 500,
      ttlMinutes: 30,
    });

    const summaryText =
      sieved.content[0].type === "text" ? sieved.content[0].text : "";
    expect(summaryText).toContain("[mcp-sieve] Output sieved");
    const match = summaryText.match(/Cached as (out_[0-9a-f]+)/);
    expect(match).not.toBeNull();
    const cacheId = match![1];

    // Query with JMESPath
    const qRes = handleSieveQuery(
      { id: cacheId, expr: "[?state=='open'] | [0:2].title" },
      cache,
      stats,
      2000
    );
    expect(qRes.isError).toBeUndefined();
    expect(JSON.parse(qRes.text)).toEqual(["Bug 1", "Bug 3"]);

    // Grep with regex and invalid regex fallback
    const gRes = handleSieveGrep(
      { id: cacheId, pattern: "Bug 10", context_lines: 1 },
      cache,
      stats,
      2000
    );
    expect(gRes.text).toContain("Bug 10");

    const badRegexRes = handleSieveGrep(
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

  it("caps oversized helper tool outputs", () => {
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

    const qRes = handleSieveQuery(
      { id: entry.id, expr: "[]" },
      cache,
      stats,
      100
    );
    expect(qRes.text).toContain("Helper output truncated");
  });
});
