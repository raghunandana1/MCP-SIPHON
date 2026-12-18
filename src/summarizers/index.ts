import { estimateTokens, formatBytes } from "../config.js";
import { summarizeJson } from "./json.js";
import { summarizeText } from "./text.js";

export interface SievedSummary {
  isJson: boolean;
  parsedJson?: unknown;
  summaryText: string;
  summaryTokens: number;
}

/**
 * Attempts to parse JSON only when the trimmed text starts like JSON.
 */
export function tryParseJson(rawText: string): {
  isJson: boolean;
  parsed?: unknown;
} {
  const trimmed = rawText.trimStart();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
    return { isJson: false };
  }
  try {
    const parsed: unknown = JSON.parse(rawText);
    return { isJson: true, parsed };
  } catch {
    return { isJson: false };
  }
}

export function buildSievedSummary(params: {
  cacheId: string;
  rawText: string;
  rawTokens: number;
  ttlMinutes: number;
}): SievedSummary {
  const { cacheId, rawText, rawTokens, ttlMinutes } = params;
  const byteSize = Buffer.byteLength(rawText, "utf8");
  const jsonCheck = tryParseJson(rawText);

  const lines: string[] = [
    `[mcp-siphon] Output sieved (~${formatBytes(byteSize)} / ~${rawTokens.toLocaleString("en-US")} tokens est.). Cached as ${cacheId} (TTL ${ttlMinutes} min).`,
  ];

  if (jsonCheck.isJson) {
    const jsonSummary = summarizeJson(jsonCheck.parsed);
    lines.push(`Structure: ${jsonSummary.structure}`);
    if (jsonSummary.keysLine) {
      lines.push(jsonSummary.keysLine);
    }
    lines.push("Preview (truncated sample):");
    lines.push(jsonSummary.preview);
    lines.push(
      `Use sieve_query(id="${cacheId}", expr="...") with a JMESPath expression (e.g. [].title or [0:5].{id: id, title: title}); use sieve_grep / sieve_slice for raw text.`
    );
  } else {
    const textSummary = summarizeText(rawText);
    lines.push(`Structure: ${textSummary.structure}`);
    lines.push("Preview (head/tail):");
    lines.push(textSummary.preview);
    lines.push(
      `Use sieve_grep(id="${cacheId}", pattern="...") or sieve_slice(id="${cacheId}", start=1, end=100) to inspect.`
    );
  }

  const summaryText = lines.join("\n");
  return {
    isJson: jsonCheck.isJson,
    parsedJson: jsonCheck.parsed,
    summaryText,
    summaryTokens: estimateTokens(summaryText),
  };
}
