import { Worker } from "node:worker_threads";
import { withWorkerSlot } from "./common.js";

export interface SafeGrepOptions {
  /** Lines of context before/after each match. */
  contextLines?: number;
  /** Stop after this many matches. */
  maxMatches?: number;
  /** Hard wall-clock limit for the regex scan. */
  timeoutMs?: number;
  /** Only the first N chars of each line are tested (limits backtracking cost). */
  maxLineChars?: number;
  /** Reject patterns longer than this. */
  maxPatternChars?: number;
}

export interface GrepMatch {
  /** 1-based line number of the match. */
  line: number;
  /** Lines (with 1-based numbers) including context. */
  block: { line: number; text: string }[];
}

export type SafeGrepResult =
  | { ok: true; matches: GrepMatch[]; truncated: boolean; usedLiteralFallback: boolean }
  | { ok: false; error: string };

const DEFAULTS: Required<SafeGrepOptions> = {
  contextLines: 2,
  maxMatches: 50,
  timeoutMs: 1500,
  maxLineChars: 2000,
  maxPatternChars: 200,
};

// Runs in a worker thread so a catastrophic regex can be killed
// without freezing the proxy's event loop (and every other tool call).
const WORKER_SRC = `
const { parentPort, workerData } = require("node:worker_threads");
const { lines, pattern, context, maxMatches, maxLineChars } = workerData;

let re;
let usedLiteralFallback = false;
try {
  re = new RegExp(pattern, "i");
} catch {
  // Invalid regex: fall back to a case-insensitive literal substring search.
  usedLiteralFallback = true;
}

const needle = pattern.toLowerCase();
const hits = [];
let truncated = false;

for (let i = 0; i < lines.length; i++) {
  const hay = lines[i].length > maxLineChars ? lines[i].slice(0, maxLineChars) : lines[i];
  const hit = usedLiteralFallback ? hay.toLowerCase().includes(needle) : re.test(hay);
  if (hit) {
    if (hits.length >= maxMatches) { truncated = true; break; }
    hits.push(i);
  }
}

const matches = hits.map((i) => {
  const start = Math.max(0, i - context);
  const end = Math.min(lines.length - 1, i + context);
  const block = [];
  for (let j = start; j <= end; j++) block.push({ line: j + 1, text: lines[j] });
  return { line: i + 1, block };
});

parentPort.postMessage({ matches, truncated, usedLiteralFallback });
`;

export async function safeGrep(
  text: string,
  pattern: string,
  options: SafeGrepOptions = {},
): Promise<SafeGrepResult> {
  const opts = { ...DEFAULTS, ...options };

  if (!pattern) return { ok: false, error: "Pattern must not be empty." };
  if (pattern.length > opts.maxPatternChars) {
    return { ok: false, error: `Pattern too long (max ${opts.maxPatternChars} chars).` };
  }

  const lines = text.split(/\r?\n/);

  return withWorkerSlot(
    () =>
      new Promise<SafeGrepResult>((resolve) => {
        const worker = new Worker(WORKER_SRC, {
          eval: true,
          workerData: {
            lines,
            pattern,
            context: opts.contextLines,
            maxMatches: opts.maxMatches,
            maxLineChars: opts.maxLineChars,
          },
        });

        let settled = false;
        const finish = (result: SafeGrepResult) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          void worker.terminate();
          resolve(result);
        };

        const timer = setTimeout(() => {
          finish({
            ok: false,
            error:
              `Search aborted after ${opts.timeoutMs}ms (pattern may be too expensive). ` +
              "Try a simpler pattern or use sieve_slice.",
          });
        }, opts.timeoutMs);

        worker.once("message", (msg) => finish({ ok: true, ...msg }));
        worker.once("error", (err) => {
          const message = err instanceof Error ? err.message : String(err);
          finish({ ok: false, error: `Search failed: ${message}` });
        });
      })
  );
}

/** Formats matches for the model, e.g. "L12: text" with "--" between blocks. */
export function formatGrepResult(result: SafeGrepResult): string {
  if (!result.ok) return `[mcp-siphon] ${result.error}`;
  if (result.matches.length === 0) return "[mcp-siphon] No matches.";

  const body = result.matches
    .map((m) =>
      m.block.map((b) => `${b.line === m.line ? ">" : " "}L${b.line}: ${b.text}`).join("\n"),
    )
    .join("\n--\n");

  const notes = [
    result.usedLiteralFallback ? "(invalid regex; searched as literal text)" : "",
    result.truncated ? "(more matches exist; refine your pattern)" : "",
  ].filter(Boolean);

  return [body, ...notes].join("\n");
}
