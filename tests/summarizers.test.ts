import { describe, expect, it } from "vitest";
import { buildSievedSummary, tryParseJson } from "../src/summarizers/index.js";
import { summarizeJson } from "../src/summarizers/json.js";
import { deduplicateLines, summarizeText } from "../src/summarizers/text.js";

describe("summarizeJson", () => {
  it("summarizes an array of objects with keys and truncated preview", () => {
    const data = Array.from({ length: 25 }, (_, i) => ({
      id: i + 1,
      title: `Issue #${i + 1}`,
      state: "open",
      body: "x".repeat(300),
    }));

    const res = summarizeJson(data);
    expect(res.structure).toBe("Array[25] of objects");
    expect(res.keysLine).toContain("id (number)");
    expect(res.keysLine).toContain("body (string, avg 300 chars)");
    expect(res.preview).toContain("Issue #1");
    expect(res.preview).toContain("+23 more items");
  });

  it("summarizes a top-level object", () => {
    const data = {
      status: "ok",
      items: [1, 2, 3],
      meta: { total: 3 },
    };
    const res = summarizeJson(data);
    expect(res.structure).toBe("Object with 3 top-level keys");
    expect(res.keysLine).toContain("items (array[3])");
  });
});

describe("summarizeText", () => {
  it("collapses consecutive duplicate lines", () => {
    const lines = ["start", "dup", "dup", "dup", "end"];
    const deduped = deduplicateLines(lines);
    expect(deduped).toEqual(["start", "dup [×3 repeats]", "end"]);
  });

  it("shows head and tail for long text logs", () => {
    const raw = Array.from({ length: 60 }, (_, i) => `log line ${i + 1}`).join(
      "\n"
    );
    const res = summarizeText(raw);
    expect(res.structure).toContain("60 lines");
    expect(res.preview).toContain("log line 1");
    expect(res.preview).toContain("lines omitted");
    expect(res.preview).toContain("log line 60");
  });

  it("handles Unicode and CJK text cleanly", () => {
    const raw = Array.from(
      { length: 40 },
      (_, i) => `第${i + 1}行: データ処理エラー 🚀`
    ).join("\n");
    const res = summarizeText(raw);
    expect(res.structure).toContain("40 lines");
    expect(res.preview).toContain("第1行: データ処理エラー 🚀");
    expect(res.preview).toContain("第40行: データ処理エラー 🚀");
  });
});

describe("buildSievedSummary & tryParseJson", () => {
  it("treats JSON-with-prefix and invalid JSON as plain text", () => {
    expect(tryParseJson('Here is the JSON: {"a": 1}').isJson).toBe(false);
    expect(tryParseJson("{not valid json").isJson).toBe(false);

    const prefixed = buildSievedSummary({
      cacheId: "out_pref",
      rawText: 'Result:\n{"id": 1}\nDone.',
      rawTokens: 2500,
      ttlMinutes: 30,
    });
    expect(prefixed.isJson).toBe(false);
    expect(prefixed.summaryText).toContain("sieve_grep");
  });

  it("routes JSON payloads to JSON summarizer and includes cache ID", () => {
    const rawText = JSON.stringify([{ id: 1, title: "Hello" }]);
    const summary = buildSievedSummary({
      cacheId: "out_abcd",
      rawText,
      rawTokens: 5000,
      ttlMinutes: 30,
    });
    expect(summary.isJson).toBe(true);
    expect(summary.summaryText).toContain("Cached as out_abcd (TTL 30 min)");
    expect(summary.summaryText).toContain("sieve_query");
  });

  it("routes non-JSON text to text summarizer", () => {
    const rawText =
      "ERROR: connection refused\n" + "at foo (bar.ts:10)\n".repeat(5);
    const summary = buildSievedSummary({
      cacheId: "out_1234",
      rawText,
      rawTokens: 3000,
      ttlMinutes: 30,
    });
    expect(summary.isJson).toBe(false);
    expect(summary.summaryText).toContain("sieve_grep");
    expect(summary.summaryText).toContain("sieve_slice");
  });
});
