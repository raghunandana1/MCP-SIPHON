import { SieveCache, StatsTracker } from "../cache.js";
import { formatBytes } from "../config.js";

export function handleSieveStats(
  cache: SieveCache,
  stats: StatsTracker
): { text: string } {
  const snap = stats.snapshot(cache.size, cache.totalBytes);
  const grossPct =
    snap.rawTokensTotal > 0
      ? ((snap.grossTokensSaved / snap.rawTokensTotal) * 100).toFixed(1)
      : "0.0";
  const netPct =
    snap.rawTokensTotal > 0
      ? ((snap.netTokensSaved / snap.rawTokensTotal) * 100).toFixed(1)
      : "0.0";

  const lines = [
    "[mcp-siphon] Session Statistics:",
    `- Tool calls: ${snap.totalToolCalls} (${snap.sievedCalls} sieved, ${snap.passthroughCalls} passed through)`,
    `- Helper queries (sieve_query / grep / slice): ${snap.helperCalls}`,
    `- Raw output tokens: ~${snap.rawTokensTotal.toLocaleString("en-US")}`,
    `- Summary tokens returned: ~${snap.summaryTokensTotal.toLocaleString("en-US")}`,
    `- Helper query tokens returned: ~${snap.helperTokensReturned.toLocaleString("en-US")}`,
    `- Gross tokens saved: ~${snap.grossTokensSaved.toLocaleString("en-US")} (${grossPct}%)`,
    `- Net tokens saved: ~${snap.netTokensSaved.toLocaleString("en-US")} (${netPct}%)`,
    `- Active cache entries: ${snap.activeCacheEntries} (${formatBytes(snap.activeCacheBytes)})`,
  ];

  return { text: lines.join("\n") };
}
