import { SieveCache, StatsTracker } from "../cache.js";
import { capHelperOutput, resolveCacheEntry } from "./common.js";

const MAX_PATTERN_LENGTH = 200;
const MAX_MATCHES = 100;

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

function buildMatcher(pattern: string): {
  test: (line: string) => boolean;
  note?: string;
} {
  if (pattern.length > MAX_PATTERN_LENGTH) {
    const literal = pattern.slice(0, MAX_PATTERN_LENGTH);
    return {
      test: (line) => line.includes(literal),
      note: `Pattern exceeded ${MAX_PATTERN_LENGTH} chars; used literal substring match.`,
    };
  }

  try {
    const regex = new RegExp(pattern, "i");
    return { test: (line) => regex.test(line) };
  } catch {
    return {
      test: (line) => line.toLowerCase().includes(pattern.toLowerCase()),
      note: "Invalid regex syntax; fell back to case-insensitive literal match.",
    };
  }
}

export function handleSieveGrep(
  args: SieveGrepArgs,
  cache: SieveCache,
  stats: StatsTracker,
  maxHelperTokens: number
): { text: string; isError?: boolean } {
  const resolved = resolveCacheEntry(cache, args.id);
  if (!resolved.ok) {
    return { text: resolved.errorText, isError: true };
  }

  const lines = resolved.entry.rawText.split(/\r?\n/);
  const ctx = Math.max(0, Math.min(20, Math.floor(args.context_lines ?? 2)));
  const matcher = buildMatcher(args.pattern);

  const matchedLineIndices: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (matcher.test(lines[i])) {
      matchedLineIndices.push(i);
      if (matchedLineIndices.length >= MAX_MATCHES) break;
    }
  }

  if (matchedLineIndices.length === 0) {
    const note = matcher.note ? ` (${matcher.note})` : "";
    const msg = `[mcp-sieve] No matches for "${args.pattern}" in ${args.id} (${lines.length} lines)${note}.`;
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
  if (matcher.note) {
    outLines.push(`[mcp-sieve] Note: ${matcher.note}`);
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

  const lines = resolved.entry.rawText.split(/\r?\n/);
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
