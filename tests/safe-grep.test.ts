import { describe, expect, it } from "vitest";
import { formatGrepResult, safeGrep } from "../src/tools/safe-grep.js";

const sample = ["alpha", "beta ERROR: disk full", "gamma", "delta", "error again", "omega"].join("\n");

describe("safeGrep", () => {
  it("finds case-insensitive matches with context", async () => {
    const r = await safeGrep(sample, "error", { contextLines: 1 });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.matches.map((m) => m.line)).toEqual([2, 5]);
      expect(r.matches[0].block.map((b) => b.line)).toEqual([1, 2, 3]);
    }
  });

  it("falls back to literal search on invalid regex", async () => {
    const r = await safeGrep("a(b\nc", "a(b");
    expect(r.ok && r.usedLiteralFallback).toBe(true);
    expect(r.ok && r.matches.length).toBe(1);
  });

  it("caps matches and flags truncation", async () => {
    const text = Array.from({ length: 100 }, () => "hit").join("\n");
    const r = await safeGrep(text, "hit", { maxMatches: 5 });
    expect(r.ok && r.matches.length).toBe(5);
    expect(r.ok && r.truncated).toBe(true);
  });

  it("rejects empty and oversized patterns", async () => {
    expect((await safeGrep(sample, "")).ok).toBe(false);
    expect((await safeGrep(sample, "a".repeat(201))).ok).toBe(false);
  });

  it("aborts catastrophic regexes instead of hanging", async () => {
    const evil = "a".repeat(40) + "!";
    const start = Date.now();
    const r = await safeGrep(evil, "(a+)+$", { timeoutMs: 500 });
    expect(Date.now() - start).toBeLessThan(3000);
    expect(r.ok).toBe(false);
  });

  it("formats results for the model", async () => {
    const out = formatGrepResult(await safeGrep(sample, "disk"));
    expect(out).toContain(">L2: beta ERROR: disk full");
  });
});
