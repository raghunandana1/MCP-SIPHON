import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export interface DownstreamServerConfig {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
}

export interface McpConfigFile {
  mcpServers: Record<string, DownstreamServerConfig>;
}

export interface SieveOptions {
  configPath: string;
  tokenThreshold: number;
  maxHelperTokens: number;
  maxRawTokens: number;
  ttlMs: number;
  maxCacheEntries: number;
  maxCacheBytes: number;
  passthroughPatterns: string[];
}

export const DEFAULT_OPTIONS: Omit<SieveOptions, "configPath"> = {
  tokenThreshold: 2000,
  maxHelperTokens: 2000,
  maxRawTokens: 16000,
  ttlMs: 30 * 60 * 1000, // 30 minutes (sliding)
  maxCacheEntries: 200,
  maxCacheBytes: 100 * 1024 * 1024, // 100 MB
  passthroughPatterns: [],
};

/**
 * Checks whether a namespaced tool name matches any passthrough pattern
 * (supports exact match or trailing `*` wildcard, e.g. `fs__read_*`).
 */
export function matchesPassthrough(
  toolName: string,
  patterns: string[]
): boolean {
  for (const raw of patterns) {
    const p = raw.trim();
    if (!p) continue;
    if (p.endsWith("*")) {
      if (toolName.startsWith(p.slice(0, -1))) return true;
    } else if (toolName === p) {
      return true;
    }
  }
  return false;
}

/**
 * Estimates token count using the fast chars/4 heuristic.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/**
 * Formats byte count into a human-readable string (e.g. "38.4 KB").
 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Loads and validates a standard `mcpServers` JSON config file (or OpenClaw's `mcp.servers`).
 */
export function loadMcpConfig(configPath: string): McpConfigFile {
  const absPath = resolve(configPath);
  const raw = readFileSync(absPath, "utf8");
  const parsed: unknown = JSON.parse(raw);

  if (typeof parsed !== "object" || parsed === null) {
    throw new Error(
      `Invalid MCP config at ${absPath}: expected a JSON object.`
    );
  }

  const root = parsed as Record<string, unknown>;
  const openClawMcp =
    typeof root.mcp === "object" && root.mcp !== null
      ? (root.mcp as Record<string, unknown>)
      : undefined;

  const rawServers =
    typeof root.mcpServers === "object" && root.mcpServers !== null
      ? root.mcpServers
      : typeof openClawMcp?.servers === "object" && openClawMcp.servers !== null
        ? openClawMcp.servers
        : undefined;

  if (!rawServers) {
    throw new Error(
      `Invalid MCP config at ${absPath}: expected an "mcpServers" map (or OpenClaw "mcp.servers").`
    );
  }

  const servers = rawServers as Record<string, unknown>;
  for (const [name, cfg] of Object.entries(servers)) {
    if (typeof cfg !== "object" || cfg === null) {
      throw new Error(`Invalid server entry "${name}" in ${absPath}.`);
    }
    const record = cfg as Record<string, unknown>;
    if (typeof record.url === "string") {
      throw new Error(
        `Remote MCP server "${name}" uses "url" (${record.url}), which is not supported yet (mcp-siphon currently supports stdio downstreams only).`
      );
    }
    if (
      typeof record.transport === "string" &&
      record.transport !== "stdio"
    ) {
      throw new Error(
        `Remote MCP server "${name}" uses transport "${record.transport}", which is not supported yet (mcp-siphon currently supports stdio downstreams only).`
      );
    }
    if (typeof record.command !== "string") {
      throw new Error(
        `Invalid server entry "${name}" in ${absPath}: missing string "command".`
      );
    }
  }

  return { mcpServers: servers as Record<string, DownstreamServerConfig> };
}

/**
 * Parses CLI arguments into SieveOptions.
 */
export function parseCliArgs(argv: string[]): SieveOptions {
  let configPath = "";
  let tokenThreshold = DEFAULT_OPTIONS.tokenThreshold;
  let maxHelperTokens = DEFAULT_OPTIONS.maxHelperTokens;
  let maxRawTokens = DEFAULT_OPTIONS.maxRawTokens;
  let ttlMs = DEFAULT_OPTIONS.ttlMs;
  let maxCacheEntries = DEFAULT_OPTIONS.maxCacheEntries;
  let maxCacheBytes = DEFAULT_OPTIONS.maxCacheBytes;
  let passthroughPatterns: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];

    if ((arg === "--config" || arg === "-c") && next) {
      configPath = next;
      i++;
    } else if ((arg === "--threshold" || arg === "-t") && next) {
      const val = Number(next);
      if (!Number.isFinite(val) || val <= 0) {
        throw new Error(`Invalid --threshold value: ${next}`);
      }
      tokenThreshold = Math.floor(val);
      i++;
    } else if (arg === "--max-helper-tokens" && next) {
      const val = Number(next);
      if (!Number.isFinite(val) || val <= 0) {
        throw new Error(`Invalid --max-helper-tokens value: ${next}`);
      }
      maxHelperTokens = Math.floor(val);
      i++;
    } else if (arg === "--max-raw-tokens" && next) {
      const val = Number(next);
      if (!Number.isFinite(val) || val <= 0) {
        throw new Error(`Invalid --max-raw-tokens value: ${next}`);
      }
      maxRawTokens = Math.floor(val);
      i++;
    } else if (arg === "--passthrough" && next) {
      passthroughPatterns = next
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      i++;
    } else if (arg === "--ttl-minutes" && next) {
      const val = Number(next);
      if (!Number.isFinite(val) || val <= 0) {
        throw new Error(`Invalid --ttl-minutes value: ${next}`);
      }
      ttlMs = Math.floor(val * 60 * 1000);
      i++;
    } else if (arg === "--max-entries" && next) {
      const val = Number(next);
      if (!Number.isFinite(val) || val <= 0) {
        throw new Error(`Invalid --max-entries value: ${next}`);
      }
      maxCacheEntries = Math.floor(val);
      i++;
    } else if (arg === "--max-mb" && next) {
      const val = Number(next);
      if (!Number.isFinite(val) || val <= 0) {
        throw new Error(`Invalid --max-mb value: ${next}`);
      }
      maxCacheBytes = Math.floor(val * 1024 * 1024);
      i++;
    } else if (arg === "--help" || arg === "-h") {
      printUsageAndExit(0);
    }
  }

  if (!configPath) {
    throw new Error("Missing required --config <path/to/mcp.json> argument.");
  }

  return {
    configPath,
    tokenThreshold,
    maxHelperTokens,
    maxRawTokens,
    ttlMs,
    maxCacheEntries,
    maxCacheBytes,
    passthroughPatterns,
  };
}

export function printUsageAndExit(code: number): never {
  const msg = [
    "mcp-siphon — Deterministic MCP proxy that sieves oversized tool outputs",
    "",
    "Usage:",
    "  mcp-siphon --init [config.json]       Auto-wrap Cursor / Claude / Antigravity configs",
    "  mcp-siphon --restore [config.json]    Restore original configs from backup",
    "  mcp-siphon --config <mcp.json> [options]",
    "",
    "Options:",
    "  -c, --config <path>          Path to standard mcpServers JSON config (required)",
    "  -t, --threshold <tokens>     Token threshold before sieving (default: 2000)",
    "  --passthrough <patterns>     Comma-separated tools to never sieve (e.g. fs__read_*)",
    "  --max-helper-tokens <tokens> Max tokens returned by sieve_query/grep/slice (default: 2000)",
    "  --max-raw-tokens <tokens>    Max tokens returned by sieve_raw (default: 16000)",
    "  --ttl-minutes <minutes>      Sliding cache entry TTL in minutes (default: 30)",
    "  --max-entries <count>        Max in-memory LRU cache entries (default: 200)",
    "  --max-mb <megabytes>         Max total cached bytes in memory (default: 100)",
    "  -h, --help                   Show this help message",
  ].join("\n");
  process.stderr.write(msg + "\n");
  process.exit(code);
}
