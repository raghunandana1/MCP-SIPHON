import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function writeFileAtomic(
  targetPath: string,
  content: string,
  mode?: number
): void {
  const tmpPath = `${targetPath}.${process.pid}.tmp`;
  writeFileSync(tmpPath, content, mode !== undefined ? { mode } : undefined);
  renameSync(tmpPath, targetPath);
}

export type ServerMapKeyPath = "mcpServers" | "mcp.servers";

export interface ClientTarget {
  label: string;
  configPath: string;
  keyPath?: ServerMapKeyPath;
}

export function getDefaultClientTargets(home: string = homedir()): ClientTarget[] {
  return [
    {
      label: "OpenClaw",
      configPath: join(home, ".openclaw", "openclaw.json"),
      keyPath: "mcp.servers",
    },
    { label: "Cursor", configPath: join(home, ".cursor", "mcp.json") },
    {
      label: "Claude Desktop (macOS)",
      configPath: join(
        home,
        "Library",
        "Application Support",
        "Claude",
        "claude_desktop_config.json"
      ),
    },
    {
      label: "Claude Desktop (Linux)",
      configPath: join(home, ".config", "Claude", "claude_desktop_config.json"),
    },
    {
      label: "Antigravity",
      configPath: join(home, ".gemini", "antigravity", "mcp_config.json"),
    },
    {
      label: "Windsurf",
      configPath: join(home, ".codeium", "windsurf", "mcp_config.json"),
    },
  ];
}

export function getDefaultEntrypointPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, "index.js");
}

export interface InitResultItem {
  label: string;
  configPath: string;
  status:
    | "wrapped"
    | "already_wrapped"
    | "skipped_missing"
    | "skipped_empty"
    | "skipped_no_stdio"
    | "error";
  message: string;
}

function isStdioServerEntry(entry: unknown): boolean {
  if (typeof entry !== "object" || entry === null) return false;
  const rec = entry as Record<string, unknown>;
  const transportOk =
    rec.transport === undefined || rec.transport === "stdio";
  return (
    typeof rec.command === "string" &&
    typeof rec.url !== "string" &&
    transportOk
  );
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function resolveKeyPath(
  parsed: Record<string, unknown>,
  preferred?: ServerMapKeyPath
): ServerMapKeyPath {
  if (preferred) return preferred;
  if (!isPlainRecord(parsed.mcpServers) && isPlainRecord(parsed.mcp) && isPlainRecord(parsed.mcp.servers)) {
    return "mcp.servers";
  }
  return "mcpServers";
}

function readServerMap(
  parsed: Record<string, unknown>,
  keyPath: ServerMapKeyPath
): Record<string, unknown> | undefined {
  if (keyPath === "mcp.servers") {
    return isPlainRecord(parsed.mcp) && isPlainRecord(parsed.mcp.servers)
      ? parsed.mcp.servers
      : undefined;
  }
  return isPlainRecord(parsed.mcpServers) ? parsed.mcpServers : undefined;
}

function writeServerMap(
  parsed: Record<string, unknown>,
  keyPath: ServerMapKeyPath,
  nextServers: Record<string, unknown>
): Record<string, unknown> {
  if (keyPath === "mcp.servers") {
    const existingMcp = isPlainRecord(parsed.mcp) ? parsed.mcp : {};
    return {
      ...parsed,
      mcp: {
        ...existingMcp,
        servers: nextServers,
      },
    };
  }
  return {
    ...parsed,
    mcpServers: nextServers,
  };
}

export function wrapClientConfig(params: {
  label: string;
  configPath: string;
  siphonDir: string;
  entrypointPath: string;
  threshold?: number;
  keyPath?: ServerMapKeyPath;
}): InitResultItem {
  const { label, configPath, siphonDir, entrypointPath, threshold } = params;

  if (!existsSync(configPath)) {
    return {
      label,
      configPath,
      status: "skipped_missing",
      message: "Config file not found.",
    };
  }

  let parsed: Record<string, unknown>;
  try {
    const raw = readFileSync(configPath, "utf8");
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      label,
      configPath,
      status: "error",
      message: `Failed to parse JSON: ${msg}`,
    };
  }

  const effectiveKeyPath = resolveKeyPath(parsed, params.keyPath);
  const servers = readServerMap(parsed, effectiveKeyPath);
  if (!servers || Object.keys(servers).length === 0) {
    return {
      label,
      configPath,
      status: "skipped_empty",
      message: `No ${effectiveKeyPath} configured.`,
    };
  }

  const serverMap = servers;
  if ("siphon" in serverMap || "mcp-siphon" in serverMap) {
    return {
      label,
      configPath,
      status: "already_wrapped",
      message: "Already wrapped with mcp-siphon.",
    };
  }

  // Partition into stdio servers (wrapped by mcp-siphon) and non-stdio/remote servers (preserved directly).
  const stdioServers: Record<string, unknown> = {};
  const preservedServers: Record<string, unknown> = {};

  for (const [name, cfg] of Object.entries(serverMap)) {
    if (isStdioServerEntry(cfg)) {
      stdioServers[name] = cfg;
    } else {
      preservedServers[name] = cfg;
    }
  }

  const stdioCount = Object.keys(stdioServers).length;
  const preservedCount = Object.keys(preservedServers).length;

  if (stdioCount === 0) {
    return {
      label,
      configPath,
      status: "skipped_no_stdio",
      message: `Skipped (${preservedCount} remote/non-stdio server(s); mcp-siphon wraps stdio servers only).`,
    };
  }

  mkdirSync(siphonDir, { recursive: true, mode: 0o700 });

  // Refresh backup on every new wrap of an unwrapped config so restores are never stale.
  const backupPath = `${configPath}.backup.json`;
  copyFileSync(configPath, backupPath);
  try {
    chmodSync(backupPath, 0o600);
  } catch {
    // Ignore chmod failures on platforms/filesystems that don't support POSIX modes.
  }

  const safeSlug = label.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const pathHash = createHash("sha256")
    .update(resolve(configPath))
    .digest("hex")
    .slice(0, 8);
  const upstreamPath = join(siphonDir, `${safeSlug}-${pathHash}-upstream.json`);
  writeFileAtomic(
    upstreamPath,
    JSON.stringify({ mcpServers: stdioServers }, null, 2) + "\n",
    0o600
  );

  const args = [entrypointPath, "--config", upstreamPath];
  if (threshold !== undefined) {
    args.push("--threshold", String(threshold));
  }

  const siphonEntry: Record<string, unknown> = {
    command: process.execPath,
    args,
  };
  if (effectiveKeyPath === "mcp.servers") {
    siphonEntry.transport = "stdio";
  }

  const updated = writeServerMap(parsed, effectiveKeyPath, {
    ...preservedServers,
    siphon: siphonEntry,
  });

  writeFileAtomic(configPath, JSON.stringify(updated, null, 2) + "\n", 0o600);

  const preservedNote =
    preservedCount > 0 ? ` (${preservedCount} remote server(s) preserved directly)` : "";

  return {
    label,
    configPath,
    status: "wrapped",
    message: `Wrapped ${stdioCount} stdio server(s)${preservedNote}. Backup: ${backupPath}`,
  };
}

export function restoreClientConfig(params: {
  label: string;
  configPath: string;
  keyPath?: ServerMapKeyPath;
}): { label: string; restored: boolean; message: string } {
  const { label, configPath } = params;
  if (!existsSync(configPath)) {
    return { label, restored: false, message: "Config file not found." };
  }

  let current: Record<string, unknown>;
  try {
    current = JSON.parse(readFileSync(configPath, "utf8")) as Record<
      string,
      unknown
    >;
  } catch {
    return { label, restored: false, message: "Failed to parse current config." };
  }

  const effectiveKeyPath = resolveKeyPath(current, params.keyPath);
  const currentServers = readServerMap(current, effectiveKeyPath);
  if (!currentServers) {
    return {
      label,
      restored: false,
      message: `No ${effectiveKeyPath} in current config.`,
    };
  }

  const serverMap = { ...currentServers };
  const siphonEntry = (serverMap.siphon ?? serverMap["mcp-siphon"]) as
    | { args?: unknown[] }
    | undefined;

  if (!siphonEntry) {
    return {
      label,
      restored: false,
      message: "Config is not wrapped by mcp-siphon; leaving untouched.",
    };
  }

  // Locate upstream config from --config arg first, falling back to backup.
  let upstreamServers: Record<string, unknown> = {};
  const args = Array.isArray(siphonEntry.args) ? siphonEntry.args : [];
  const cfgIdx = args.indexOf("--config");
  const upstreamPath =
    cfgIdx !== -1 && typeof args[cfgIdx + 1] === "string"
      ? (args[cfgIdx + 1] as string)
      : undefined;

  const backupPath = `${configPath}.backup.json`;
  if (upstreamPath && existsSync(upstreamPath)) {
    const up = JSON.parse(
      readFileSync(upstreamPath, "utf8")
    ) as Record<string, unknown>;
    upstreamServers =
      readServerMap(up, "mcpServers") ??
      readServerMap(up, "mcp.servers") ??
      {};
  } else if (existsSync(backupPath)) {
    const bak = JSON.parse(
      readFileSync(backupPath, "utf8")
    ) as Record<string, unknown>;
    upstreamServers =
      readServerMap(bak, effectiveKeyPath) ??
      readServerMap(bak, "mcpServers") ??
      {};
  } else {
    return { label, restored: false, message: "No upstream or backup found." };
  }

  delete serverMap.siphon;
  delete serverMap["mcp-siphon"];

  // Merge restored upstream servers with any post-install servers & top-level keys.
  const mergedConfig = writeServerMap(current, effectiveKeyPath, {
    ...upstreamServers,
    ...serverMap,
  });

  writeFileAtomic(
    configPath,
    JSON.stringify(mergedConfig, null, 2) + "\n",
    0o600
  );
  return {
    label,
    restored: true,
    message: `Restored stdio servers while preserving post-install changes.`,
  };
}

export function runInitCli(params: {
  targetConfigPath?: string;
  threshold?: number;
  homeDir?: string;
  entrypointPath?: string;
}): InitResultItem[] {
  const home = params.homeDir ?? homedir();
  const siphonDir = join(home, ".mcp-siphon");
  const entrypointPath = params.entrypointPath ?? getDefaultEntrypointPath();

  const targets: ClientTarget[] = params.targetConfigPath
    ? [{ label: "Custom", configPath: resolve(params.targetConfigPath) }]
    : getDefaultClientTargets(home);

  return targets.map((t) =>
    wrapClientConfig({
      label: t.label,
      configPath: t.configPath,
      siphonDir,
      entrypointPath,
      threshold: params.threshold,
      keyPath: t.keyPath,
    })
  );
}

export function runRestoreCli(params: {
  targetConfigPath?: string;
  homeDir?: string;
}): Array<{ label: string; restored: boolean; message: string }> {
  const home = params.homeDir ?? homedir();
  const targets: ClientTarget[] = params.targetConfigPath
    ? [{ label: "Custom", configPath: resolve(params.targetConfigPath) }]
    : getDefaultClientTargets(home);

  return targets.map((t) => restoreClientConfig(t));
}
