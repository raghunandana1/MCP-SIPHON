# mcp-sieve

A zero-config MCP proxy that keeps oversized tool outputs out of your model's context. It caches the full result locally, returns a compact structural summary, and lets the model pull only what it needs.

## Why It Exists

A single MCP tool call (like `github__list_issues` or `postgres__query`) can return tens of thousands of tokens of noisy JSON or logs.

Existing tools in this space—such as `mcp-router`, `mcp-compress-router`, `mcp-lazy-proxy`, `terse`, and `Easy MCP Proxy`—focus mainly on schema lazy-loading, proxying, or general compression. `mcp-sieve` focuses specifically on **deterministic, predictable output sieving**:
- No LLM in the loop
- Type-aware structural summaries (JSON & text/logs)
- Safe, read-only JMESPath queries + ReDoS-protected `grep` / `slice`
- Zero external server setup (`stdio` proxy)

## How It Works

```text
[AI Client] ──▶ call github__get_issue
                    ▼
┌────────────────────────────────────────────┐
│ mcp-sieve                                  │
│ 1. Forward call to the real MCP server     │
│ 2. Estimate total text size (default:      │
│    2,000 tokens)                           │
│ 3. Below threshold / error /               │
│    structuredContent ─▶ return unchanged   │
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
--ttl-minutes <minutes>      Sliding cache entry TTL in minutes (default: 30)
--max-entries <count>        Max in-memory LRU cache entries (default: 200)
--max-mb <megabytes>         Max total cached bytes in memory (default: 100)
```

## Helper Tools Exposed to the Model

- `sieve_query(id, expr)` — Evaluate a JMESPath expression against cached JSON (e.g. `[0:5].{id: id, title: title}`).
- `sieve_grep(id, pattern, context_lines)` — Search cached text or pretty-printed JSON with a timeout-protected regex or literal fallback.
- `sieve_slice(id, start, end)` — Read a 1-based line range from cached output.
- `sieve_stats()` — Report gross and net token savings for the current session.

## Limitations (MVP)

- **Stdio downstreams only**: Remote `url` (HTTP/SSE) server entries fail loudly at startup.
- **`structuredContent` pass-through**: Tool results containing `structuredContent` are passed through untouched so client `outputSchema` validation is never broken.

## Development

```bash
npm run typecheck
npm test
npm run build
```

## License

MIT
