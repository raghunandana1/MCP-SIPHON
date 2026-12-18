#!/usr/bin/env node
import { loadMcpConfig, parseCliArgs, printUsageAndExit } from "./config.js";
import { runInitCli, runRestoreCli } from "./init.js";
import { SieveProxy } from "./proxy.js";

function parseOptionalFlagValue(argv: string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag);
  if (idx === -1) return undefined;
  const next = argv[idx + 1];
  if (!next || next.startsWith("-")) return undefined;
  return next;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);

  if (argv.includes("--init")) {
    const targetConfigPath = parseOptionalFlagValue(argv, "--init");
    const thresholdRaw =
      parseOptionalFlagValue(argv, "--threshold") ??
      parseOptionalFlagValue(argv, "-t");
    const threshold = thresholdRaw ? Number(thresholdRaw) : undefined;
    const results = runInitCli({
      targetConfigPath,
      threshold:
        threshold !== undefined && Number.isFinite(threshold) && threshold > 0
          ? Math.floor(threshold)
          : undefined,
    });

    for (const r of results) {
      if (r.status !== "skipped_missing") {
        process.stderr.write(`[mcp-siphon] ${r.label}: ${r.message}\n`);
      }
    }
    const wrappedCount = results.filter((r) => r.status === "wrapped").length;
    if (wrappedCount === 0) {
      process.stderr.write(
        `[mcp-siphon] No unwrapped MCP client configs found. Pass --init <path/to/mcp.json> to target a specific file.\n`
      );
    } else {
      process.stderr.write(
        `[mcp-siphon] Done! Restart/reload your AI app to activate mcp-siphon. (Undo anytime with --restore)\n`
      );
    }
    return;
  }

  if (argv.includes("--restore")) {
    const targetConfigPath = parseOptionalFlagValue(argv, "--restore");
    const results = runRestoreCli({ targetConfigPath });
    for (const r of results) {
      if (r.restored) {
        process.stderr.write(`[mcp-siphon] ${r.label}: ${r.message}\n`);
      }
    }
    return;
  }

  let options;
  try {
    options = parseCliArgs(argv);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[mcp-siphon] Error: ${msg}\n\n`);
    printUsageAndExit(1);
  }

  const config = loadMcpConfig(options.configPath);
  const proxy = new SieveProxy(config, options);

  const shutdown = async () => {
    await proxy.close();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  await proxy.start();
}

main().catch((err) => {
  const msg = err instanceof Error ? err.stack ?? err.message : String(err);
  process.stderr.write(`[mcp-siphon] Fatal error: ${msg}\n`);
  process.exit(1);
});
