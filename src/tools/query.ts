import { search } from "@jmespath-community/jmespath";
import { SieveCache, StatsTracker } from "../cache.js";
import { capHelperOutput, resolveCacheEntry } from "./common.js";

export interface SieveQueryArgs {
  id: string;
  expr: string;
}

export function handleSieveQuery(
  args: SieveQueryArgs,
  cache: SieveCache,
  stats: StatsTracker,
  maxHelperTokens: number
): { text: string; isError?: boolean } {
  const resolved = resolveCacheEntry(cache, args.id);
  if (!resolved.ok) {
    return { text: resolved.errorText, isError: true };
  }

  const { entry } = resolved;
  if (!entry.isJson) {
    return {
      text: `[mcp-siphon] Cache ID "${args.id}" is plain text, not JSON. Use sieve_grep or sieve_slice instead.`,
      isError: true,
    };
  }

  let queryResult: unknown;
  try {
    queryResult = search(entry.parsedJson as Parameters<typeof search>[0], args.expr);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      text: `[mcp-siphon] Invalid JMESPath expression "${args.expr}": ${message}`,
      isError: true,
    };
  }

  const formatted =
    queryResult === undefined ? "null" : JSON.stringify(queryResult, null, 2);

  const capped = capHelperOutput(
    formatted,
    maxHelperTokens,
    "Narrow your JMESPath expression (e.g. slice arrays with [0:10] or project fewer fields)."
  );
  stats.recordHelperCall(capped.tokens);

  return { text: capped.text };
}
