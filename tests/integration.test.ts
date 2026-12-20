import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { describe, expect, it } from "vitest";

describe("real stdio MCP integration", () => {
  it("proxies a real stdio MCP server, sieves large JSON, and serves sieve_query/grep/stats", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "mcp-siphon-e2e-"));
    const configPath = join(tempDir, "mcp.json");
    const fixturePath = resolve("tests/fixtures/echo-mcp-server.mjs");
    const cliPath = resolve("dist/index.js");

    writeFileSync(
      configPath,
      JSON.stringify({
        mcpServers: {
          mock: {
            command: process.execPath,
            args: [fixturePath],
          },
        },
      })
    );

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cliPath, "--config", configPath, "--threshold", "300"],
      cwd: tempDir,
    });

    const client = new Client(
      { name: "integration-test-client", version: "0.1.0" },
      { capabilities: {} }
    );

    try {
      await client.connect(transport);

      const { tools } = await client.listTools();
      const names = tools.map((t) => t.name);
      expect(names).toContain("sieve_query");
      expect(names).toContain("sieve_grep");
      expect(names).toContain("sieve_slice");
      expect(names).toContain("sieve_stats");
      expect(names).toContain("mock__small_ping");
      expect(names).toContain("mock__big_json");

      // Small output passes through unchanged
      const pingRes = await client.callTool({
        name: "mock__small_ping",
        arguments: {},
      });
      expect(pingRes.content).toEqual([{ type: "text", text: "pong" }]);

      // Large output is sieved
      const bigRes = await client.callTool({
        name: "mock__big_json",
        arguments: {},
      });
      const firstBlock = bigRes.content[0];
      expect(firstBlock.type).toBe("text");
      const summary = firstBlock.type === "text" ? firstBlock.text : "";
      expect(summary).toContain("[mcp-siphon] Output sieved");
      const match = summary.match(/Cached as (out_[0-9a-f]+)/);
      expect(match).not.toBeNull();
      const cacheId = match![1];

      // Query cached output via sieve_query
      const queryRes = await client.callTool({
        name: "sieve_query",
        arguments: { id: cacheId, expr: "[0:2].title" },
      });
      const qBlock = queryRes.content[0];
      expect(qBlock.type).toBe("text");
      expect(JSON.parse(qBlock.type === "text" ? qBlock.text : "")).toEqual([
        "Item 1",
        "Item 2",
      ]);

      // Grep minified JSON via pretty-printed cache
      const grepRes = await client.callTool({
        name: "sieve_grep",
        arguments: { id: cacheId, pattern: "Item 42", context_lines: 1 },
      });
      const gBlock = grepRes.content[0];
      expect(gBlock.type === "text" ? gBlock.text : "").toContain("Item 42");

      // Stats reflect both calls
      const statsRes = await client.callTool({
        name: "sieve_stats",
        arguments: {},
      });
      const sBlock = statsRes.content[0];
      expect(sBlock.type === "text" ? sBlock.text : "").toContain(
        "Tool calls: 2 (1 sieved, 1 passed through)"
      );
    } finally {
      await client.close();
      rmSync(tempDir, { recursive: true, force: true });
    }
  }, 15000);
});
