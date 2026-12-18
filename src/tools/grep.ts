import { Worker } from "node:worker_threads";
import { SieveCache, StatsTracker } from "../cache.js";
import { capHelperOutput, resolveCacheEntry } from "./common.js";

const MAX_PATTERN_LENGTH = 200;
const MAX_MATCHES = 100;
const MAX_REGEX_LINE_CHARS = 10_000;
const DEFAULT_REGEX_TIMEOUT_MS = 250;

export interface SieveGrepArgs {
  id: string;
  pattern: string;
  context_lines?: number;
}

export interface SieveSliceArgs {
  id: string;
  start: number;
  end: number;
}

const REGEX_WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const { lines, pattern, maxMatches, maxLineChars } = workerData;
const regex = new RegExp(pattern, "i");
const matches = [];
for (let i = 0; i < lines.length; i++) {
  const line = lines[i].length > maxLineChars ? lines[i].slice(0, maxLineChars) : lines[i];
  if (regex.test(line)) {
    matches.push(i);
    if (matches.length >= maxMatches) break;
  }
}
parentPort.postMessage(matches);
`;

function isValidRegex(pattern: string): boolean {
  try {
    new RegExp(pattern, "i");
    return true;
  } catch {
    return false;
  }
}

function runRegexInWorker(
  lines: string[],
  pattern: string,
  timeoutMs: number
): Promise<{ status: "ok"; indices: number[] } | { status: "timeout" }> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(REGEX_WORKER_SOURCE, {
      eval: true,
      workerData: {
        lines,
        pattern,
        maxMatches: MAX_MATCHES,
        maxLineChars: MAX_REGEX_LINE_CHARS,
      },
    });

    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      void worker.terminate();
      resolve({ status: "timeout" });
    }, timeoutMs);

    worker.once("message", (indices: number[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ status: "ok", indices });
    });

    worker.once("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
  });
}

function findLiteralMatches(lines: string[], pattern: string): number[] {
  const needle = pattern.toLowerCase();
  const matches: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].toLowerCase().includes(needle)) {
      matches.push(i);
      if (matches.length >= MAX_MATCHES) break;
    }
  }
  return matches;
}

export async function handleSieveGrep(
  args: SieveGrepArgs,
  cache: SieveCache,
  stats: StatsTracker,
  maxHelperTokens: number,
  regexTimeoutMs: number = DEFAULT_REGEX_TIMEOUT_MS
): Promise<{ text: string; isError?: boolean }> {
  const resolved = resolveCacheEntry(cache, args.id);
  if (!resolved.ok) {
    return { text: resolved.errorText, isError: true };
  }

  const lines = resolved.entry.grepText.split(/\r?\n/);
  const ctx = Math.max(0, Math.min(20, Math.floor(args.context_lines ?? 2)));

  let matchedLineIndices: number[];
  let note: string | undefined;

  if (args.pattern.length > MAX_PATTERN_LENGTH) {
    const literal = args.pattern.slice(0, MAX_PATTERN_LENGTH);
    note = `Pattern exceeded ${MAX_PATTERN_LENGTH} chars; used literal substring match.`;
    matchedLineIndices = findLiteralMatches(lines, literal);
  } else if (!isValidRegex(args.pattern)) {
    note = "Invalid regex syntax; fell back to case-insensitive literal match.";
    matchedLineIndices = findLiteralMatches(lines, args.pattern);
  } else {
    const workerRes = await runRegexInWorker(
      lines,
      args.pattern,
      regexTimeoutMs
    );
    if (workerRes.status === "timeout") {
      return {
        text: `[mcp-sieve] Regex "${args.pattern}" timed out after ${regexTimeoutMs}ms (possible catastrophic backtracking / ReDoS). Simplify the pattern or use a literal substring.`,
        isError: true,
      };
    }
    matchedLineIndices = workerRes.indices;
  }

  if (matchedLineIndices.length === 0) {
    const noteSuffix = note ? ` (${note})` : "";
    const msg = `[mcp-sieve] No matches for "${args.pattern}" in ${args.id} (${lines.length} lines)${noteSuffix}.`;
    stats.recordHelperCall(Math.ceil(msg.length / 4));
    return { text: msg };
  }

  // Merge overlapping context ranges cleanly.
  const ranges: Array<[number, number]> = [];
  for (const idx of matchedLineIndices) {
    const start = Math.max(0, idx - ctx);
    const end = Math.min(lines.length - 1, idx + ctx);
    const prev = ranges[ranges.length - 1];
    if (prev && start <= prev[1] + 1) {
      prev[1] = Math.max(prev[1], end);
    } else {
      ranges.push([start, end]);
    }
  }

  const outLines: string[] = [];
  if (note) {
    outLines.push(`[mcp-sieve] Note: ${note}`);
  }
  outLines.push(
    `[mcp-sieve] Found ${matchedLineIndices.length}${matchedLineIndices.length >= MAX_MATCHES ? "+" : ""} matching lines in ${args.id} (total ${lines.length} lines):`
  );

  for (const [start, end] of ranges) {
    if (ranges.length > 1) outLines.push("---");
    for (let i = start; i <= end; i++) {
      outLines.push(`${i + 1}: ${lines[i]}`);
    }
  }

  const capped = capHelperOutput(
    outLines.join("\n"),
    maxHelperTokens,
    "Use a more specific pattern or smaller context_lines."
  );
  stats.recordHelperCall(capped.tokens);

  return { text: capped.text };
}

export function handleSieveSlice(
  args: SieveSliceArgs,
  cache: SieveCache,
  stats: StatsTracker,
  maxHelperTokens: number
): { text: string; isError?: boolean } {
  const resolved = resolveCacheEntry(cache, args.id);
  if (!resolved.ok) {
    return { text: resolved.errorText, isError: true };
  }

  const lines = resolved.entry.grepText.split(/\r?\n/);
  const startLine = Math.max(1, Math.floor(args.start));
  const endLine = Math.min(lines.length, Math.floor(args.end));

  if (endLine < startLine) {
    return {
      text: `[mcp-sieve] Invalid line range ${args.start}..${args.end} (total ${lines.length} lines).`,
      isError: true,
    };
  }

  const slice = lines
    .slice(startLine - 1, endLine)
    .map((line, idx) => `${startLine + idx}: ${line}`);

  const header = `[mcp-sieve] Lines ${startLine}–${endLine} of ${lines.length} (${args.id}):`;
  const capped = capHelperOutput(
    [header, ...slice].join("\n"),
    maxHelperTokens,
    "Request a smaller line range."
  );
  stats.recordHelperCall(capped.tokens);

  return { text: capped.text };
}
