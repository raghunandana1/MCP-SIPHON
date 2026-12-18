import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  CallToolResult,
  ListToolsRequestSchema,
  Tool,
  ToolListChangedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { SieveCache, StatsTracker } from "./cache.js";
import {
  DownstreamServerConfig,
  McpConfigFile,
  SieveOptions,
  estimateTokens,
  matchesPassthrough,
} from "./config.js";
import { buildSievedSummary } from "./summarizers/index.js";
import { handleSieveGrep, handleSieveSlice } from "./tools/grep.js";
import { handleSieveQuery } from "./tools/query.js";
import { handleSieveRaw } from "./tools/raw.js";
import { handleSieveStats } from "./tools/stats.js";

const NAMESPACE_SEP = "__";

interface DownstreamHandle {
  name: string;
  client: Client;
  transport: StdioClientTransport;
}

interface RoutedTool {
  namespacedName: string;
  serverName: string;
  originalName: string;
  tool: Tool;
}

export const HELPER_TOOLS: Tool[] = [
  {
    name: "sieve_query",
    description:
      "Query a cached JSON tool output using a JMESPath expression (e.g. '[].title', '[0:5].{id: id, state: state}').",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description:
            "Cache ID returned in the [mcp-siphon] summary (e.g. out_8f3a).",
        },
        expr: {
          type: "string",
          description: "JMESPath expression to evaluate against the cached JSON.",
        },
      },
      required: ["id", "expr"],
    },
  },
  {
    name: "sieve_grep",
    description:
      "Search a cached tool output (text, logs, or JSON) with a regex or substring pattern and return matching lines with context.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "Cache ID returned in the [mcp-siphon] summary.",
        },
        pattern: {
          type: "string",
          description: "Case-insensitive regex or substring to search for.",
        },
        context_lines: {
          type: "number",
          description: "Number of surrounding lines to include (default 2, max 20).",
        },
      },
      required: ["id", "pattern"],
    },
  },
  {
    name: "sieve_slice",
    description:
      "Read a specific 1-based line range from a cached tool output.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "Cache ID returned in the [mcp-siphon] summary.",
        },
        start: {
          type: "number",
          description: "1-based start line number (inclusive).",
        },
        end: {
          type: "number",
          description: "1-based end line number (inclusive).",
        },
      },
      required: ["id", "start", "end"],
    },
  },
  {
    name: "sieve_raw",
    description:
      "Retrieve the full raw cached output for a cache ID (capped at maxRawTokens) when a summary is insufficient.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "Cache ID returned in the [mcp-siphon] summary.",
        },
      },
      required: ["id"],
    },
  },
  {
    name: "sieve_stats",
    description:
      "Show mcp-siphon session statistics including gross and net token savings.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
];

function buildChildEnv(
  customEnv?: Record<string, string>
): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === "string") merged[k] = v;
  }
  if (customEnv) {
    Object.assign(merged, customEnv);
  }
  return merged;
}

/**
 * Core sieving logic for a downstream CallToolResult.
 * Passes through errors, structuredContent (to preserve outputSchema), non-text blocks,
 * and responses whose combined text tokens are at or below tokenThreshold.
 */
export function processDownstreamResult(params: {
  toolName: string;
  result: CallToolResult;
  cache: SieveCache;
  stats: StatsTracker;
  tokenThreshold: number;
  ttlMinutes: number;
  passthroughPatterns?: string[];
}): CallToolResult {
  const {
    toolName,
    result,
    cache,
    stats,
    tokenThreshold,
    ttlMinutes,
    passthroughPatterns = [],
  } = params;

  if (result.isError) {
    return result;
  }

  if (matchesPassthrough(toolName, passthroughPatterns)) {
    const textTokens = result.content.reduce(
      (sum, b) => (b.type === "text" ? sum + estimateTokens(b.text) : sum),
      0
    );
    stats.recordPassthrough(textTokens);
    return result;
  }

  // Pass through structuredContent untouched so client outputSchema validation never breaks.
  if (result.structuredContent !== undefined) {
    const textTokens = result.content.reduce(
      (sum, b) => (b.type === "text" ? sum + estimateTokens(b.text) : sum),
      0
    );
    const structuredTokens = estimateTokens(
      JSON.stringify(result.structuredContent)
    );
    stats.recordPassthrough(textTokens + structuredTokens);
    return result;
  }

  const textBlocks: string[] = [];
  const nonTextBlocks: CallToolResult["content"] = [];

  for (const block of result.content) {
    if (block.type === "text") {
      textBlocks.push(block.text);
    } else {
      nonTextBlocks.push(block);
    }
  }

  if (textBlocks.length === 0) {
    return result;
  }

  const combinedText = textBlocks.join("\n\n");
  const rawTokens = estimateTokens(combinedText);

  if (rawTokens <= tokenThreshold) {
    stats.recordPassthrough(rawTokens);
    return result;
  }

  const cacheId = cache.reserveId();
  const summary = buildSievedSummary({
    cacheId,
    rawText: combinedText,
    rawTokens,
    ttlMinutes,
  });

  const entry = cache.set({
    id: cacheId,
    toolName,
    rawText: combinedText,
    parsedJson: summary.parsedJson,
    isJson: summary.isJson,
    rawTokens,
    summaryTokens: summary.summaryTokens,
  });

  // If the payload exceeds maxCacheBytes, pass through rather than returning a dead cache ID.
  if (!entry) {
    stats.recordPassthrough(rawTokens);
    return result;
  }

  stats.recordSieved(rawTokens, summary.summaryTokens);

  return {
    ...result,
    content: [
      {
        type: "text" as const,
        text: summary.summaryText,
      },
      ...nonTextBlocks,
    ],
  };
}

export class SieveProxy {
  private readonly options: SieveOptions;
  private readonly config: McpConfigFile;
  private readonly cache: SieveCache;
  private readonly stats: StatsTracker;
  private readonly server: Server;
  private readonly downstreams = new Map<string, DownstreamHandle>();
  private readonly toolMap = new Map<string, RoutedTool>();
  private downstreamsReady: Promise<void> = Promise.resolve();

  constructor(config: McpConfigFile, options: SieveOptions) {
    this.config = config;
    this.options = options;
    this.cache = new SieveCache(
      options.ttlMs,
      options.maxCacheEntries,
      undefined,
      options.maxCacheBytes
    );
    this.stats = new StatsTracker();

    this.server = new Server(
      {
        name: "mcp-siphon",
        version: "0.1.0",
      },
      {
        capabilities: {
          tools: { listChanged: true },
        },
      }
    );

    this.registerHandlers();
  }

  private registerHandlers(): void {
    this.server.setRequestHandler(ListToolsRequestSchema, async () => {
      await this.downstreamsReady;
      const downstreamTools = Array.from(this.toolMap.values()).map((rt) => ({
        ...rt.tool,
        name: rt.namespacedName,
        description: `[${rt.serverName}] ${rt.tool.description ?? ""}`.trim(),
      }));

      return {
        tools: [...HELPER_TOOLS, ...downstreamTools],
      };
    });

    this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      await this.downstreamsReady;
      const { name, arguments: args = {} } = request.params;

      if (name === "sieve_query") {
        const res = await handleSieveQuery(
          {
            id: String(args.id ?? ""),
            expr: String(args.expr ?? ""),
          },
          this.cache,
          this.stats,
          this.options.maxHelperTokens
        );
        return {
          content: [{ type: "text", text: res.text }],
          isError: res.isError,
        };
      }

      if (name === "sieve_grep") {
        const res = await handleSieveGrep(
          {
            id: String(args.id ?? ""),
            pattern: String(args.pattern ?? ""),
            context_lines:
              typeof args.context_lines === "number"
                ? args.context_lines
                : undefined,
          },
          this.cache,
          this.stats,
          this.options.maxHelperTokens
        );
        return {
          content: [{ type: "text", text: res.text }],
          isError: res.isError,
        };
      }

      if (name === "sieve_slice") {
        const res = handleSieveSlice(
          {
            id: String(args.id ?? ""),
            start: Number(args.start ?? 1),
            end: Number(args.end ?? 100),
          },
          this.cache,
          this.stats,
          this.options.maxHelperTokens
        );
        return {
          content: [{ type: "text", text: res.text }],
          isError: res.isError,
        };
      }

      if (name === "sieve_raw") {
        const res = handleSieveRaw(
          { id: String(args.id ?? "") },
          this.cache,
          this.stats,
          this.options.maxRawTokens
        );
        return {
          content: [{ type: "text", text: res.text }],
          isError: res.isError,
        };
      }

      if (name === "sieve_stats") {
        const res = handleSieveStats(this.cache, this.stats);
        return {
          content: [{ type: "text", text: res.text }],
        };
      }

      const routed = this.toolMap.get(name);
      if (!routed) {
        return {
          content: [
            {
              type: "text",
              text: `[mcp-siphon] Unknown tool "${name}".`,
            },
          ],
          isError: true,
        };
      }

      const handle = this.downstreams.get(routed.serverName);
      if (!handle) {
        return {
          content: [
            {
              type: "text",
              text: `[mcp-siphon] Downstream server "${routed.serverName}" is not connected.`,
            },
          ],
          isError: true,
        };
      }

      const rawResult = (await handle.client.callTool({
        name: routed.originalName,
        arguments: args,
      })) as CallToolResult;

      return processDownstreamResult({
        toolName: name,
        result: rawResult,
        cache: this.cache,
        stats: this.stats,
        tokenThreshold: this.options.tokenThreshold,
        ttlMinutes: Math.round(this.options.ttlMs / 60000),
        passthroughPatterns: this.options.passthroughPatterns,
      });
    });
  }

  private async refreshServerTools(
    serverName: string,
    client: Client
  ): Promise<void> {
    // Fetch all pages first so a mid-pagination failure preserves existing mappings.
    const collected: Tool[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined);
      collected.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor);

    for (const [key, val] of this.toolMap) {
      if (val.serverName === serverName) {
        this.toolMap.delete(key);
      }
    }

    for (const tool of collected) {
      const namespacedName = `${serverName}${NAMESPACE_SEP}${tool.name}`;
      const existing = this.toolMap.get(namespacedName);
      if (existing && existing.serverName !== serverName) {
        process.stderr.write(
          `[mcp-siphon] Warning: tool name collision on "${namespacedName}" (keeping "${existing.serverName}", skipping "${serverName}")\n`
        );
        continue;
      }
      this.toolMap.set(namespacedName, {
        namespacedName,
        serverName,
        originalName: tool.name,
        tool,
      });
    }
  }

  private async connectDownstream(
    serverName: string,
    cfg: DownstreamServerConfig
  ): Promise<void> {
    const transport = new StdioClientTransport({
      command: cfg.command,
      args: cfg.args ?? [],
      env: buildChildEnv(cfg.env),
      cwd: cfg.cwd,
    });

    const client = new Client(
      { name: `mcp-siphon-client-${serverName}`, version: "0.1.0" },
      { capabilities: {} }
    );

    client.setNotificationHandler(
      ToolListChangedNotificationSchema,
      async () => {
        try {
          await this.refreshServerTools(serverName, client);
          await this.server.sendToolListChanged();
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          process.stderr.write(
            `[mcp-siphon] Failed to refresh tools for "${serverName}": ${msg}\n`
          );
        }
      }
    );

    await client.connect(transport);
    this.downstreams.set(serverName, { name: serverName, client, transport });
    await this.refreshServerTools(serverName, client);
  }

  async start(): Promise<void> {
    // Connect upstream stdio transport immediately so MCP `initialize` never times out
    // while slow downstream servers (e.g. `npx`) are starting up.
    const serverTransport = new StdioServerTransport();
    await this.server.connect(serverTransport);

    const entries = Object.entries(this.config.mcpServers);
    this.downstreamsReady = Promise.all(
      entries.map(async ([name, cfg]) => {
        try {
          await this.connectDownstream(name, cfg);
          process.stderr.write(
            `[mcp-siphon] Connected downstream "${name}"\n`
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          process.stderr.write(
            `[mcp-siphon] Warning: failed to connect "${name}": ${msg}\n`
          );
        }
      })
    ).then(async () => {
      process.stderr.write(
        `[mcp-siphon] Ready (${this.toolMap.size} downstream tools, threshold=${this.options.tokenThreshold} tokens)\n`
      );
      try {
        await this.server.sendToolListChanged();
      } catch {
        // Client may not be listening for notifications yet.
      }
    });

    await this.downstreamsReady;
  }

  async close(): Promise<void> {
    await this.server.close();
    await Promise.all(
      Array.from(this.downstreams.values()).map(async (h) => {
        try {
          await h.client.close();
        } catch {
          // Ignore shutdown errors from child processes.
        }
      })
    );
  }
}
