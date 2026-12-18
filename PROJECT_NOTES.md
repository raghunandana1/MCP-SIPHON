# mcp-sieve — Project Overview & Build Notes

## What `mcp-sieve` Is
`mcp-sieve` is a zero-config Model Context Protocol (MCP) proxy that keeps oversized tool outputs out of an AI model's context window.

### Why It Exists
A single MCP tool call (such as `github__list_issues`, `postgres__query`, or `playwright_snapshot`) can return tens of thousands of tokens of noisy JSON or logs. `mcp-sieve` sits between the AI client and downstream MCP servers and handles large outputs **deterministically and predictably**:
- No LLM in the loop
- Type-aware structural summaries (JSON & text/logs)
- Safe, read-only query language (JMESPath) + grep/slice
- Zero external server setup (runs over `stdio`)

---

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

### Pass-Through Rules
The proxy leaves responses untouched when:
- `isError` is `true`
- Content blocks are non-text (e.g., images, binary resources)
- Text blocks are at or below the configured token threshold (default `2000` tokens, estimated via `chars / 4`)

---

## What Was Built (MVP)

### 1. Project & Tooling Setup
- Initialized local git repo at `/Users/tzierrr/.gemini/antigravity/scratch/mcp-sieve`
- Configured TypeScript (`ES2022` / `NodeNext`, strict mode) in `tsconfig.json`
- Installed `@modelcontextprotocol/sdk` (`1.32.3`), `jmespath`, `typescript`, and `vitest`
- Added `LICENSE` (MIT), `.gitignore`, and `README.md`

### 2. CLI & Configuration (`src/index.ts`, `src/config.ts`)
- `loadMcpConfig`: Loads and validates standard `mcpServers` JSON config files.
- `parseCliArgs`: Supports:
  - `-c, --config <path>` (required)
  - `-t, --threshold <tokens>` (default: `2000`)
  - `--max-helper-tokens <tokens>` (default: `2000`)
  - `--ttl-minutes <minutes>` (default: `30`)
  - `--max-entries <count>` (default: `200`)
- `src/index.ts`: Starts `SieveProxy` over `StdioServerTransport` and handles `SIGINT` / `SIGTERM` graceful shutdown.

### 3. Proxy & Namespaced Routing (`src/proxy.ts`)
- `SieveProxy` connects to each configured downstream `stdio` MCP server, collects its tools, and namespaces them as `<serverName>__<toolName>` to avoid tool name collisions.
- Exposes 4 built-in helper tools: `sieve_query`, `sieve_grep`, `sieve_slice`, and `sieve_stats`.
- `processDownstreamResult` inspects each `CallToolResult`, caches oversized text blocks, and returns the compact `[mcp-sieve]` summary with the assigned cache ID.

### 4. In-Memory LRU Cache & Stats (`src/cache.ts`)
- `SieveCache`: In-memory LRU map with TTL and short `out_<hex>` IDs. Tracks expired IDs separately so lookups on expired entries return a clear expiration error rather than a generic "not found".
- `StatsTracker`: Tracks raw output tokens, summary tokens returned, and helper-query tokens returned to compute both **gross** and **net** token savings.

### 5. Deterministic Summarizers (`src/summarizers/`)
- `src/summarizers/json.ts`: Detects arrays vs. objects, computes item/key counts, field types, average string lengths for long fields, and a truncated sample preview.
- `src/summarizers/text.ts`: Counts lines, collapses consecutive identical lines (`[×N repeats]`), and shows head/tail previews.
- `src/summarizers/index.ts`: Detects JSON vs. plain text and formats the `[mcp-sieve]` summary header, byte/token estimate, TTL, and usage hint.

### 6. Helper Tools (`src/tools/`)
- `src/tools/query.ts` (`sieve_query`): Evaluates JMESPath expressions against cached JSON.
- `src/tools/grep.ts` (`sieve_grep`, `sieve_slice`): Case-insensitive regex search (with literal substring fallback on invalid regex and a 200-char pattern cap) and 1-based line slicing.
- `src/tools/stats.ts` (`sieve_stats`): Reports tool call counts, active cache entries, and gross/net token savings.
- `src/tools/common.ts`: Shared cache lookup error formatting and `capHelperOutput` (prevents helper queries themselves from flooding the context window).

---

## Verification
- `npm run build` (`tsc`) compiled cleanly with exit code `0`.
- `npm test` (`vitest run`) passed **2 test files, 11 tests**:
  - `tests/summarizers.test.ts` (6 tests): JSON array/object summarization, text duplicate collapsing, head/tail truncation, and summary routing.
  - `tests/proxy.test.ts` (5 tests): Cache TTL expiration, LRU eviction, pass-through rules (small text, errors, images), end-to-end sieving + `sieve_query` / `sieve_grep` / `sieve_slice` / `sieve_stats`, and helper output capping.

---

## Planned V2 Features (Not Yet Implemented)
- HTML / accessibility-snapshot summarizer (`src/summarizers/html.ts`)
- Per-tool strip rules in `.sieverc.json` (e.g., strip `body` / `avatar_url` from `github__*`)
- Secret / PII redaction on previews and query results
- Optional disk cache (`0600` permissions in user cache dir)
- TUI / web inspector (`--ui`)
- Optional integration with an external schema-pruning tool
