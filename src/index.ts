#!/usr/bin/env node
import { loadMcpConfig, parseCliArgs, printUsageAndExit } from "./config.js";
import { SieveProxy } from "./proxy.js";

async function main(): Promise<void> {
  let options;
  try {
    options = parseCliArgs(process.argv.slice(2));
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
