# mcp-sieve

A zero-config MCP proxy that keeps oversized tool outputs out of your model's context. It caches the full result locally, returns a compact structural summary, and lets the model pull only what it needs.

## Why It Exists

A single MCP tool call (like `github__list_issues` or `postgres__query`) can return tens of thousands of tokens of noisy JSON or logs. `mcp-sieve` focuses on being **deterministic and predictable**: type-aware summaries, a safe query language (JMESPath), no LLM in the loop, and no server setup.

## How It Works

```text
[AI Client] ──▶ call github__get_issue
                    ▼
┌────────────────────────────────────────────┐
│ mcp-sieve                                  │
│ 1. Forward call to the real MCP server     │
│ 2. Estimate size (default: 2,000 tokens)   │
│ 3. Below threshold ─▶ return unchanged     │
│ 4. Above threshold ─▶ cache in-memory,     │
│    return compact summary + cache_id       │
│                                            │
│ Helper tools: sieve_query, sieve_grep,     │
│               sieve_slice, sieve_stats     │
└────────────────────────────────────────────┘
                    ▼
            [Real MCP servers]
```

## Quick Start

1. Build locally:

```bash
npm install
npm run build
```

2. Point your MCP client (Cursor, Claude Desktop, Antigravity, etc.) at `mcp-sieve` with your existing `mcpServers` JSON file:

```json
{
  "mcpServers": {
    "sieve": {
      "command": "node",
      "args": [
        "/path/to/mcp-sieve/dist/index.js",
        "--config",
        "/path/to/your/mcp.json"
      ]
    }
  }
}
```

### CLI Options

```text
-c, --config <path>          Path to standard mcpServers JSON config (required)
-t, --threshold <tokens>     Token threshold before sieving (default: 2000)
--max-helper-tokens <tokens> Max tokens returned by sieve_* tools (default: 2000)
--ttl-minutes <minutes>      Cache entry TTL in minutes (default: 30)
--max-entries <count>        Max in-memory LRU cache entries (default: 200)
```

## Helper Tools Exposed to the Model

- `sieve_query(id, expr)` — Evaluate a JMESPath expression against cached JSON (e.g. `[0:5].{id: id, title: title}`).
- `sieve_grep(id, pattern, context_lines)` — Search cached text or JSON with a regex/substring pattern.
- `sieve_slice(id, start, end)` — Read a 1-based line range from cached output.
- `sieve_stats()` — Report gross and net token savings for the current session.

## Development

```bash
npm run typecheck
npm test
npm run build
```

## License

MIT
