# mcp-siphon

A zero-config MCP proxy that keeps oversized tool outputs out of your model's context. It caches the full result locally, returns a compact structural summary, and lets the model pull only what it needs.

## Why It Exists

A single MCP tool call (like `github__list_issues` or `postgres__query`) can return tens of thousands of tokens of noisy JSON or logs.

Existing tools in this space—such as `mcp-router`, `mcp-compress-router`, `mcp-lazy-proxy`, `terse`, and `Easy MCP Proxy`—focus mainly on schema lazy-loading, proxying, or general compression. `mcp-siphon` focuses specifically on **deterministic, predictable output sieving**:
- No LLM in the loop
- Type-aware structural summaries (JSON & text/logs)
- Safe, read-only JMESPath queries + ReDoS-protected `grep` / `slice`
- Zero external server setup (`stdio` proxy)

## How It Works

```text
[AI Client] ──▶ call github__get_issue
                    ▼
┌────────────────────────────────────────────┐
│ mcp-siphon                                  │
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

## Benchmark Results (Deterministic Stdio Workload)

Measured via `npm run benchmark` ([benchmarks/run-benchmark.mjs](benchmarks/run-benchmark.mjs)) over real `stdio` MCP using 4 MCPMark-inspired oversized-output scenarios and deterministic `sieve_query` / `sieve_grep` retrieval (no LLM in the loop; tokens estimated via `chars / 4`):

| Scenario | Raw Tokens | Summary + Query | Net Saved | Raw ms | Sieve+Query ms | Verified |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| GitHub Issues (50 items JSON) | 10,493 | 335 + 28 = 363 | 96.5% | 1.9 | 33.5 | PASS |
| Postgres Query (150 rows JSON) | 7,341 | 238 + 41 = 279 | 96.2% | 0.5 | 1.7 | PASS |
| CI Build Log (543 lines w/ repeats) | 8,064 | 449 + 87 = 536 | 93.4% | 0.3 | 7.6 | PASS |
| Student Records (150 rows text) | 7,557 | 1,326 + 99 = 1,425 | 81.1% | 0.3 | 5.7 | PASS |
| **Total** | **33,455** | **2,603** | **92.2%** | — | — | **4/4 PASS** |

To run a live LLM accuracy (`Pass@1`) benchmark with **MCPMark** (`arXiv:2509.24002`), see [benchmarks/README.md](benchmarks/README.md).

## Quick Start (Zero Manual JSON)

1. Clone and build:

```bash
git clone https://github.com/raghunandana1/MCP-SIPHON.git
cd MCP-SIPHON
npm install
npm run build
```

2. Auto-wrap your AI app's existing MCP servers (Cursor, Claude Desktop, Antigravity, Windsurf):

```bash
node dist/index.js --init
```

3. Restart or reload your AI app. That's it — oversized tool outputs (>2,000 tokens) are now sieved automatically in the background. *(To undo anytime, run `node dist/index.js --restore`.)*

<details>
<summary>Manual MCP config (if you prefer configuring by hand)</summary>

```json
{
  "mcpServers": {
    "siphon": {
      "command": "node",
      "args": [
        "/path/to/MCP-SIPHON/dist/index.js",
        "--config",
        "/path/to/your/mcp.json"
      ]
    }
  }
}
```

</details>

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
