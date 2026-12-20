# mcp-siphon

**Deterministic MCP proxy that sieves oversized tool outputs into compact summaries + JMESPath/grep queries.**

A single MCP tool call (like `github__list_issues` or `postgres__query`) can return tens of thousands of tokens of noisy JSON or logs. `mcp-siphon` caches oversized outputs in memory, returns a compact structural summary, and lets the model pull only the fields or lines it needs—with **no LLM in the loop** and **zero API keys**.

> **Early results:** **4/4 Pass@1** with **60.9% fewer API-reported tokens** (`48,774 → 19,055`) on a 4-task `gemini-3.5-flash-lite` live eval (including schema overhead and follow-up turns), and up to **~92% payload reduction** on large outputs in a scripted `stdio` benchmark. External **MCPMark** suite evaluation is next.

> **Existing alternatives:** `mcp-router`, `mcp-compress-router`, `mcp-lazy-proxy`, `terse`, and `Easy MCP Proxy` focus mainly on schema lazy-loading or general proxying. `mcp-siphon` focuses specifically on deterministic output sieving with JMESPath + worker-isolated grep.

## How It Works

```text
[AI Client] ──▶ call github__get_issue
                    ▼
┌────────────────────────────────────────────┐
│ mcp-siphon                                 │
│ 1. Forward call to the real MCP server     │
│ 2. Estimate total text size (default:      │
│    2,000 tokens via chars/4)               │
│ 3. Below threshold / error / passthrough / │
│    structuredContent ─▶ return unchanged   │
│ 4. Above threshold ─▶ cache in-memory,     │
│    return compact summary + cache_id       │
│                                            │
│ Helper tools: sieve_query, sieve_grep,     │
│    sieve_slice, sieve_raw, sieve_stats     │
└────────────────────────────────────────────┘
                    ▼
            [Real MCP servers]
```

## Sample Summaries

**JSON payload (e.g. 50 GitHub issues):**
```text
[mcp-siphon] Output sieved (~41.0 KB / ~10,493 tokens est.). Cached as out_8f3a (TTL 30 min).
Structure: Array[50] of objects
Keys: id (number), number (number), title (string), state (string), user (object), labels (array[1]), body (string, avg 565 chars)
Preview (truncated sample):
[
  {
    "id": 10001,
    "number": 401,
    "title": "Issue #1: routine maintenance task",
    "state": "open",
    "body": "Steps to reproduce:\n1. Start proxy\n2. Send concurrent requests..."
  },
  "... (+48 more items)"
]
Use sieve_query(id="out_8f3a", expr="...") with a JMESPath expression (e.g. [].title or [0:5].{id: id, title: title}); use sieve_grep / sieve_slice for raw text.
```

**Text / log payload:**
```text
[mcp-siphon] Output sieved (~31.5 KB / ~8,064 tokens est.). Cached as out_1c9b (TTL 30 min).
Structure: Text (543 lines, 39 consecutive duplicate lines collapsed)
Preview (head/tail):
[2026-12-18T19:00:01Z] INFO  worker: compiling module_1.ts
... (479 lines omitted) ...
    at Object.processBatch (/app/src/runner.ts:88:12) [×40 repeats]
[2026-12-18T19:04:12Z] ERROR worker: TypeError: Cannot read properties of undefined (reading 'cacheKey')
Use sieve_grep(id="out_1c9b", pattern="...") or sieve_slice(id="out_1c9b", start=1, end=100) to inspect.
```

> **Note on untrusted outputs:** Summaries include truncated samples of the underlying tool output, so standard prompt-injection caution applies when querying untrusted issues/logs. Use `sieve_raw(id)` if a summary omits detail you need to inspect in full.

## Quick Start

1. Clone and build:

```bash
git clone https://github.com/raghunandana1/MCP-SIPHON.git
cd MCP-SIPHON
npm install
npm run build
```

2. Auto-wrap your AI app's existing MCP servers (**OpenClaw**, Cursor, Claude Desktop, Antigravity, Windsurf):

```bash
node dist/index.js --init
```

`--init` creates a `0600` backup (`<config>.backup.json`), wraps local `stdio` servers (preserving remote HTTP/SSE servers untouched), writes upstream configs atomically with `0600` permissions, and never logs `env` values. Undo anytime with `node dist/index.js --restore`.

3. Restart or reload your AI app (for OpenClaw: `openclaw gateway restart`).

### OpenClaw Setup & Triage Skill

`mcp-siphon` supports OpenClaw's `~/.openclaw/openclaw.json` (`mcp.servers`) format natively:

```bash
# 1. Wrap your configured stdio servers in ~/.openclaw/openclaw.json
node dist/index.js --init

# 2. Install the triage skill so OpenClaw extracts fields/errors instead of calling sieve_raw blindly
mkdir -p ~/.openclaw/skills/mcp-siphon-triage
cp skills/mcp-siphon-triage/SKILL.md ~/.openclaw/skills/mcp-siphon-triage/SKILL.md

# 3. Restart the gateway and verify MCP connectivity
openclaw gateway restart
openclaw mcp status --verbose
```

See [examples/openclaw.json](examples/openclaw.json) for manual `mcp.servers` configuration and [skills/mcp-siphon-triage/SKILL.md](skills/mcp-siphon-triage/SKILL.md) for the triage workflow.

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
        "/path/to/your/mcp.json",
        "--passthrough",
        "fs__read_*"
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
--passthrough <patterns>     Comma-separated tools to never sieve (e.g. fs__read_*)
--max-helper-tokens <tokens> Max tokens returned by sieve_query/grep/slice (default: 2000)
--max-raw-tokens <tokens>    Max tokens returned by sieve_raw (default: 16000)
--ttl-minutes <minutes>      Sliding cache entry TTL in minutes (default: 30)
--max-entries <count>        Max in-memory LRU cache entries (default: 200)
--max-mb <megabytes>         Max total cached bytes in memory (default: 100)
```

## Helper Tools & Safety

- `sieve_query(id, expr)` — Evaluate a JMESPath expression against cached JSON (`@jmespath-community/jmespath`).
- `sieve_grep(id, pattern, context_lines)` — Case-insensitive regex search (or literal fallback) executed inside a `node:worker_threads` **Worker** with a `1500ms` timeout and `2,000`-char per-line cap so catastrophic backtracking (ReDoS) cannot freeze the proxy's event loop.
- `sieve_slice(id, start, end)` — Read a 1-based line range from cached text or pretty-printed JSON.
- `sieve_raw(id)` — Escape hatch to retrieve the full cached output (capped at `--max-raw-tokens`).
- `sieve_stats()` — Report gross and net token savings for the current session.

## Protocol Support & Limitations

| Feature / Behavior | Status | Notes |
| --- | --- | --- |
| `tools/list` & `tools/call` (text) | Supported | Sieved above `--threshold`; namespaced as `<server>__<tool>` |
| `image` / `audio` / `resource` blocks | Passed through | Never modified or dropped |
| `structuredContent` | Passed through | Untouched so client `outputSchema` validation never breaks |
| `isError: true` results | Passed through | Errors are never hidden |
| `notifications/tools/list_changed` | Forwarded | Refreshes tool list and notifies upstream client |
| `resources/*`, `prompts/*`, `progress` | Not proxied | Out of scope for MVP |
| Remote `url` (HTTP/SSE) downstreams | Not supported | Fails loudly at startup (`stdio` downstreams only) |
| Cache persistence | In-memory only | `cache_id`s are lost when the proxy process restarts |

## Benchmark Results

### 1. Live LLM Accuracy Benchmark (`gemini-3.5-flash-lite`)

Measured via `GEMINI_API_KEY=... npm run benchmark:llm` ([benchmarks/llm-eval.mjs](benchmarks/llm-eval.mjs)) over real `stdio` MCP. Token counts below are **actual API-reported `usageMetadata.totalTokenCount`** across all turns—including the 5 `sieve_*` tool schemas and all follow-up `sieve_query` / `sieve_grep` round trips:

| Task | Base Pass | Base Reported Tokens | Base Turns | Siphon Pass | Siphon Reported Tokens | Siphon Turns | Reported Saved |
| --- | :---: | ---: | :---: | :---: | ---: | :---: | ---: |
| GitHub Issue #437 | PASS | 9,103 | 2 | PASS | 3,343 | 3 | 63.3% |
| Postgres Top Spender | PASS | 13,073 | 2 | PASS | 3,232 | 3 | 75.3% |
| CI Log TypeError | PASS | 18,296 | 2 | PASS | 6,756 | 4 | 63.1% |
| Student Duplicate Name | PASS | 8,302 | 2 | PASS | 5,724 | 3 | 31.1% |
| **Total (Pass@1)** | **4/4** | **48,774** | — | **4/4** | **19,055** | — | **60.9%** |

### 2. Deterministic Stdio Workload (Payload & Latency)

Measured via `npm run benchmark` ([benchmarks/run-benchmark.mjs](benchmarks/run-benchmark.mjs)) over real `stdio` MCP:

- **Methodology & caveats:**
  - Token counts are estimated using `chars / 4`.
  - Follow-up `sieve_query` / `sieve_grep` calls are **scripted 1-shot queries** (best case—real LLMs may take extra turns or issue broader queries).
  - The 5 `sieve_*` tool schemas add a fixed per-request overhead (printed at runtime by `npm run benchmark`, ~458 tokens).
  - `Verified: PASS` checks that the expected target fields/lines are present in the retrieved helper output.
  - Our custom live LLM evaluation (`gemini-3.5-flash-lite`, 4 tasks, 1 run each) is shown in section 1 above; external **MCPMark** suite evaluation remains pending (see [benchmarks/README.md](benchmarks/README.md)).

| Scenario | Raw Tokens | Net Tokens | Net Saved | p50/p95/p99 ms | Naive Trunc | mcp-siphon |
| --- | ---: | ---: | ---: | ---: | :---: | :---: |
| GitHub Issues (50 items JSON) | 10,493 | 363 | 96.5% | 26.1 / 323.9 / 323.9 | FAIL | PASS |
| Postgres Query (150 rows JSON) | 7,341 | 279 | 96.2% | 24.8 / 33.3 / 33.3 | FAIL | PASS |
| CI Build Log (543 lines w/ repeats) | 8,064 | 537 | 93.3% | 15.0 / 23.2 / 23.2 | FAIL | PASS |
| Student Records (150 rows text) | 7,557 | 1,425 | 81.1% | 18.5 / 24.8 / 24.8 | FAIL | PASS |
| **Total (15 iters/scenario)** | **33,455** | **2,604** | **92.2%** | — | **0/4** | **4/4** |

`mcp-siphon` proxy child process peak RSS during the 61-call run: **96.9 MB** (`60` active cache entries, `3.21 MB` cached).

## Development

```bash
npm run typecheck
npm test
npm run build
npm run benchmark
```

## License

MIT
