import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runInitCli, runRestoreCli } from "../src/init.js";

describe("init and restore CLI helpers", () => {
  it("wraps an existing client config, creates backup & upstream file, is idempotent, and restores", () => {
    const fakeHome = mkdtempSync(join(tmpdir(), "mcp-siphon-init-"));
    try {
      const cursorDir = join(fakeHome, ".cursor");
      mkdirSync(cursorDir, { recursive: true });
      const cursorCfg = join(cursorDir, "mcp.json");
      const original = {
        mcpServers: {
          github: { command: "npx", args: ["-y", "github-mcp"] },
        },
      };
      writeFileSync(cursorCfg, JSON.stringify(original, null, 2));

      // First run wraps it
      const first = runInitCli({
        homeDir: fakeHome,
        entrypointPath: "/abs/dist/index.js",
        threshold: 1500,
      });
      const cursorRes = first.find((r) => r.label === "Cursor");
      expect(cursorRes?.status).toBe("wrapped");

      const wrapped = JSON.parse(readFileSync(cursorCfg, "utf8")) as {
        mcpServers: { siphon: { command: string; args: string[] } };
      };
      expect(wrapped.mcpServers.siphon).toBeDefined();
      expect(wrapped.mcpServers.siphon.args).toContain("/abs/dist/index.js");
      expect(wrapped.mcpServers.siphon.args).toContain("1500");

      const upstreamPath = join(fakeHome, ".mcp-siphon", "cursor-upstream.json");
      expect(existsSync(upstreamPath)).toBe(true);
      expect(JSON.parse(readFileSync(upstreamPath, "utf8"))).toEqual(original);

      // Second run is idempotent
      const second = runInitCli({
        homeDir: fakeHome,
        entrypointPath: "/abs/dist/index.js",
      });
      expect(second.find((r) => r.label === "Cursor")?.status).toBe(
        "already_wrapped"
      );

      // Restore brings back the exact original config
      const restored = runRestoreCli({ homeDir: fakeHome });
      expect(restored.find((r) => r.label === "Cursor")?.restored).toBe(true);
      expect(JSON.parse(readFileSync(cursorCfg, "utf8"))).toEqual(original);
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });
});
