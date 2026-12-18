import { CacheEntry, CacheLookupResult, SieveCache } from "../cache.js";
import { estimateTokens } from "../config.js";

export type ResolvedCacheResult =
  | { ok: true; entry: CacheEntry }
  | { ok: false; errorText: string };

export function resolveCacheEntry(
  cache: SieveCache,
  id: string
): ResolvedCacheResult {
  const lookup: CacheLookupResult = cache.get(id);
  if (lookup.status === "hit") {
    return { ok: true, entry: lookup.entry };
  }
  if (lookup.status === "expired") {
    return {
      ok: false,
      errorText: `[mcp-siphon] Cache ID "${lookup.id}" has expired. Re-run the original tool call to fetch fresh output.`,
    };
  }
  return {
    ok: false,
    errorText: `[mcp-siphon] Cache ID "${lookup.id}" not found. It may have been evicted from the LRU cache or never existed.`,
  };
}

export function capHelperOutput(
  text: string,
  maxTokens: number,
  narrowHint: string
): { text: string; tokens: number; truncated: boolean } {
  const tokens = estimateTokens(text);
  if (tokens <= maxTokens) {
    return { text, tokens, truncated: false };
  }

  const maxChars = maxTokens * 4;
  const sliced = text.slice(0, maxChars);
  const cappedText =
    `${sliced}\n\n[mcp-siphon] Helper output truncated (~${tokens.toLocaleString("en-US")} tokens exceeds cap of ${maxTokens.toLocaleString("en-US")}). ${narrowHint}`;
  return {
    text: cappedText,
    tokens: estimateTokens(cappedText),
    truncated: true,
  };
}

const MAX_CONCURRENT_WORKERS = 4;
let activeWorkers = 0;
const workerWaitQueue: Array<() => void> = [];

/**
 * Bounds concurrent worker_threads spawns across sieve_grep and sieve_query
 * to prevent unbounded memory consumption under bursty parallel tool calls.
 */
export async function withWorkerSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeWorkers >= MAX_CONCURRENT_WORKERS) {
    await new Promise<void>((resolve) => {
      workerWaitQueue.push(resolve);
    });
  }
  activeWorkers++;
  try {
    return await fn();
  } finally {
    activeWorkers--;
    const next = workerWaitQueue.shift();
    if (next) next();
  }
}
