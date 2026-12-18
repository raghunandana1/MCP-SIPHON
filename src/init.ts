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

export interface ClientTarget {
  label: string;
  configPath: string;
}

export function getDefaultClientTargets(home: string = homedir()): ClientTarget[] {
  return [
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
  return typeof rec.command === "string" && typeof rec.url !== "string";
}

export function wrapClientConfig(params: {
  label: string;
  configPath: string;
  siphonDir: string;
  entrypointPath: string;
  threshold?: number;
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

  const servers = parsed.mcpServers;
  if (
    typeof servers !== "object" ||
    servers === null ||
    Object.keys(servers).length === 0
  ) {
    return {
      label,
      configPath,
      status: "skipped_empty",
      message: "No mcpServers configured.",
    };
  }

  const serverMap = servers as Record<string, unknown>;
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

  const updated: Record<string, unknown> = {
    ...parsed,
    mcpServers: {
      ...preservedServers,
      siphon: {
        command: process.execPath,
        args,
      },
    },
  };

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

  const currentServers = current.mcpServers;
  if (typeof currentServers !== "object" || currentServers === null) {
    return { label, restored: false, message: "No mcpServers in current config." };
  }

  const serverMap = { ...(currentServers as Record<string, unknown>) };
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
    const up = JSON.parse(readFileSync(upstreamPath, "utf8")) as {
      mcpServers?: Record<string, unknown>;
    };
    upstreamServers = up.mcpServers ?? {};
  } else if (existsSync(backupPath)) {
    const bak = JSON.parse(readFileSync(backupPath, "utf8")) as {
      mcpServers?: Record<string, unknown>;
    };
    upstreamServers = bak.mcpServers ?? {};
  } else {
    return { label, restored: false, message: "No upstream or backup found." };
  }

  delete serverMap.siphon;
  delete serverMap["mcp-siphon"];

  // Merge restored upstream servers with any post-install servers & top-level keys.
  const mergedConfig: Record<string, unknown> = {
    ...current,
    mcpServers: {
      ...upstreamServers,
      ...serverMap,
    },
  };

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
