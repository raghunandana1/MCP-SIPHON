import { SieveCache, StatsTracker } from "../cache.js";
import { capHelperOutput, resolveCacheEntry } from "./common.js";

export interface SieveRawArgs {
  id: string;
}

export function handleSieveRaw(
  args: SieveRawArgs,
  cache: SieveCache,
  stats: StatsTracker,
  maxRawTokens: number
): { text: string; isError?: boolean } {
  const resolved = resolveCacheEntry(cache, args.id);
  if (!resolved.ok) {
    return { text: resolved.errorText, isError: true };
  }

  const capped = capHelperOutput(
    resolved.entry.rawText,
    maxRawTokens,
    "Use sieve_query, sieve_grep, or sieve_slice to inspect specific sections."
  );
  stats.recordHelperCall(capped.tokens);

  return { text: capped.text };
}
