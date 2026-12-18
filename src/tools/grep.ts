import { SieveCache, StatsTracker } from "../cache.js";
import { capHelperOutput, resolveCacheEntry } from "./common.js";
import { formatGrepResult, safeGrep } from "./safe-grep.js";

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

export async function handleSieveGrep(
  args: SieveGrepArgs,
  cache: SieveCache,
  stats: StatsTracker,
  maxHelperTokens: number,
  regexTimeoutMs: number = 1500
): Promise<{ text: string; isError?: boolean }> {
  const resolved = resolveCacheEntry(cache, args.id);
  if (!resolved.ok) {
    return { text: resolved.errorText, isError: true };
  }

  const contextLines = Math.max(
    0,
    Math.min(20, Math.floor(args.context_lines ?? 2))
  );

  const grepResult = await safeGrep(resolved.entry.grepText, args.pattern, {
    contextLines,
    timeoutMs: regexTimeoutMs,
  });

  const formatted = formatGrepResult(grepResult);
  if (!grepResult.ok) {
    return { text: formatted, isError: true };
  }

  const capped = capHelperOutput(
    formatted,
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
      text: `[mcp-siphon] Invalid line range ${args.start}..${args.end} (total ${lines.length} lines).`,
      isError: true,
    };
  }

  const slice = lines
    .slice(startLine - 1, endLine)
    .map((line, idx) => `${startLine + idx}: ${line}`);

  const header = `[mcp-siphon] Lines ${startLine}–${endLine} of ${lines.length} (${args.id}):`;
  const capped = capHelperOutput(
    [header, ...slice].join("\n"),
    maxHelperTokens,
    "Request a smaller line range."
  );
  stats.recordHelperCall(capped.tokens);

  return { text: capped.text };
}
