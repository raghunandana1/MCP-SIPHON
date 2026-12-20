import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runInitCli, runRestoreCli } from "../src/init.js";

describe("init and restore CLI helpers", () => {
  it("wraps stdio servers, preserves remote url servers, is idempotent, and restores", () => {
    const fakeHome = mkdtempSync(join(tmpdir(), "mcp-siphon-init-"));
    try {
      const cursorDir = join(fakeHome, ".cursor");
      mkdirSync(cursorDir, { recursive: true });
      const cursorCfg = join(cursorDir, "mcp.json");
      const original = {
        mcpServers: {
          github: { command: "npx", args: ["-y", "github-mcp"] },
          remoteApi: { url: "https://example.com/mcp" },
        },
      };
      writeFileSync(cursorCfg, JSON.stringify(original, null, 2));

      // First run wraps stdio server and preserves remoteApi directly
      const first = runInitCli({
        homeDir: fakeHome,
        entrypointPath: "/abs/dist/index.js",
        threshold: 1500,
      });
      const cursorRes = first.find((r) => r.label === "Cursor");
      expect(cursorRes?.status).toBe("wrapped");

      const wrapped = JSON.parse(readFileSync(cursorCfg, "utf8")) as {
        mcpServers: Record<string, { command?: string; args?: string[]; url?: string }>;
      };
      expect(wrapped.mcpServers.siphon).toBeDefined();
      expect(wrapped.mcpServers.remoteApi).toEqual({
        url: "https://example.com/mcp",
      });
      expect(wrapped.mcpServers.siphon.args).toContain("/abs/dist/index.js");
      expect(wrapped.mcpServers.siphon.args).toContain("1500");

      const siphonFiles = readdirSync(join(fakeHome, ".mcp-siphon"));
      expect(siphonFiles).toHaveLength(1);
      const upstream = JSON.parse(
        readFileSync(join(fakeHome, ".mcp-siphon", siphonFiles[0]), "utf8")
      ) as { mcpServers: Record<string, unknown> };
      expect(upstream.mcpServers.github).toBeDefined();
      expect(upstream.mcpServers.remoteApi).toBeUndefined();

      // Second run is idempotent
      const second = runInitCli({
        homeDir: fakeHome,
        entrypointPath: "/abs/dist/index.js",
      });
      expect(second.find((r) => r.label === "Cursor")?.status).toBe(
        "already_wrapped"
      );

      // Simulate user adding a new server & setting after --init
      const postInstall = JSON.parse(readFileSync(cursorCfg, "utf8")) as {
        mcpServers: Record<string, unknown>;
        customSetting?: boolean;
      };
      postInstall.mcpServers.addedLater = { command: "node", args: ["later.js"] };
      postInstall.customSetting = true;
      writeFileSync(cursorCfg, JSON.stringify(postInstall, null, 2));

      // Restore brings back original servers AND preserves post-install additions
      const restored = runRestoreCli({ homeDir: fakeHome });
      expect(restored.find((r) => r.label === "Cursor")?.restored).toBe(true);
      const afterRestore = JSON.parse(readFileSync(cursorCfg, "utf8")) as {
        mcpServers: Record<string, unknown>;
        customSetting?: boolean;
      };
      expect(afterRestore.mcpServers.github).toEqual(original.mcpServers.github);
      expect(afterRestore.mcpServers.remoteApi).toEqual(
        original.mcpServers.remoteApi
      );
      expect(afterRestore.mcpServers.addedLater).toEqual({
        command: "node",
        args: ["later.js"],
      });
      expect(afterRestore.mcpServers.siphon).toBeUndefined();
      expect(afterRestore.customSetting).toBe(true);
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  it("generates unique upstream filenames for different custom configs and skips remote-only configs", () => {
    const fakeHome = mkdtempSync(join(tmpdir(), "mcp-siphon-custom-"));
    try {
      const cfgA = join(fakeHome, "a.json");
      const cfgB = join(fakeHome, "b.json");
      const cfgRemoteOnly = join(fakeHome, "remote.json");

      writeFileSync(
        cfgA,
        JSON.stringify({ mcpServers: { a: { command: "node", args: ["a.js"] } } })
      );
      writeFileSync(
        cfgB,
        JSON.stringify({ mcpServers: { b: { command: "node", args: ["b.js"] } } })
      );
      writeFileSync(
        cfgRemoteOnly,
        JSON.stringify({ mcpServers: { r: { url: "https://example.com/mcp" } } })
      );

      runInitCli({ homeDir: fakeHome, targetConfigPath: cfgA });
      runInitCli({ homeDir: fakeHome, targetConfigPath: cfgB });
      const remoteRes = runInitCli({
        homeDir: fakeHome,
        targetConfigPath: cfgRemoteOnly,
      });

      expect(remoteRes[0].status).toBe("skipped_no_stdio");
      const files = readdirSync(join(fakeHome, ".mcp-siphon"));
      expect(files).toHaveLength(2);
      expect(existsSync(cfgRemoteOnly)).toBe(true);
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  it("wraps OpenClaw mcp.servers in ~/.openclaw/openclaw.json, preserves HTTP servers & sibling keys, and restores", () => {
    const fakeHome = mkdtempSync(join(tmpdir(), "mcp-siphon-openclaw-"));
    try {
      const openclawDir = join(fakeHome, ".openclaw");
      mkdirSync(openclawDir, { recursive: true });
      const openclawCfg = join(openclawDir, "openclaw.json");
      const original = {
        agent: { model: "openai/gpt-5" },
        mcp: {
          enabled: true,
          servers: {
            github: { command: "npx", args: ["-y", "github-mcp"], transport: "stdio" },
            remoteSse: { url: "https://mcp.example.com/sse", transport: "sse" },
          },
        },
      };
      writeFileSync(openclawCfg, JSON.stringify(original, null, 2));

      const initRes = runInitCli({
        homeDir: fakeHome,
        entrypointPath: "/abs/dist/index.js",
        threshold: 1800,
      });
      const ocRes = initRes.find((r) => r.label === "OpenClaw");
      expect(ocRes?.status).toBe("wrapped");

      const wrapped = JSON.parse(readFileSync(openclawCfg, "utf8")) as {
        agent: { model: string };
        mcp: {
          enabled: boolean;
          servers: Record<string, { command?: string; args?: string[]; url?: string; transport?: string }>;
        };
      };
      expect(wrapped.agent.model).toBe("openai/gpt-5");
      expect(wrapped.mcp.enabled).toBe(true);
      expect(wrapped.mcp.servers.siphon).toBeDefined();
      expect(wrapped.mcp.servers.siphon.transport).toBe("stdio");
      expect(wrapped.mcp.servers.siphon.args).toContain("1800");
      expect(wrapped.mcp.servers.github).toBeUndefined();
      expect(wrapped.mcp.servers.remoteSse).toEqual(original.mcp.servers.remoteSse);

      // Post-install server added to OpenClaw config
      wrapped.mcp.servers.addedLater = { command: "node", args: ["custom.js"] };
      writeFileSync(openclawCfg, JSON.stringify(wrapped, null, 2));

      const restored = runRestoreCli({ homeDir: fakeHome });
      expect(restored.find((r) => r.label === "OpenClaw")?.restored).toBe(true);

      const afterRestore = JSON.parse(readFileSync(openclawCfg, "utf8")) as typeof wrapped;
      expect(afterRestore.mcp.enabled).toBe(true);
      expect(afterRestore.mcp.servers.siphon).toBeUndefined();
      expect(afterRestore.mcp.servers.github).toEqual(original.mcp.servers.github);
      expect(afterRestore.mcp.servers.remoteSse).toEqual(original.mcp.servers.remoteSse);
      expect(afterRestore.mcp.servers.addedLater).toEqual({
        command: "node",
        args: ["custom.js"],
      });
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });
});
