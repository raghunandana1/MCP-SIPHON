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
  status: "wrapped" | "already_wrapped" | "skipped_missing" | "skipped_empty" | "error";
  message: string;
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

  mkdirSync(siphonDir, { recursive: true, mode: 0o700 });

  const backupPath = `${configPath}.backup.json`;
  if (!existsSync(backupPath)) {
    copyFileSync(configPath, backupPath);
    try {
      chmodSync(backupPath, 0o600);
    } catch {
      // Ignore chmod failures on platforms/filesystems that don't support POSIX modes.
    }
  }

  const safeSlug = label.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const upstreamPath = join(siphonDir, `${safeSlug}-upstream.json`);
  writeFileAtomic(
    upstreamPath,
    JSON.stringify({ mcpServers: serverMap }, null, 2) + "\n",
    0o600
  );

  const args = [entrypointPath, "--config", upstreamPath];
  if (threshold !== undefined) {
    args.push("--threshold", String(threshold));
  }

  const updated: Record<string, unknown> = {
    ...parsed,
    mcpServers: {
      siphon: {
        command: process.execPath,
        args,
      },
    },
  };

  writeFileAtomic(configPath, JSON.stringify(updated, null, 2) + "\n", 0o600);

  return {
    label,
    configPath,
    status: "wrapped",
    message: `Wrapped ${Object.keys(serverMap).length} server(s). Backup: ${backupPath}`,
  };
}

export function restoreClientConfig(params: {
  label: string;
  configPath: string;
}): { label: string; restored: boolean; message: string } {
  const { label, configPath } = params;
  const backupPath = `${configPath}.backup.json`;
  if (!existsSync(backupPath)) {
    return { label, restored: false, message: "No backup found." };
  }
  copyFileSync(backupPath, configPath);
  return { label, restored: true, message: `Restored from ${backupPath}` };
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
