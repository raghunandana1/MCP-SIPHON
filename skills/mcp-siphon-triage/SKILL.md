---
name: mcp-siphon-triage
description: Triage oversized GitHub issues, database query results, and CI build logs in OpenClaw without flooding your context window, using mcp-siphon's deterministic query and grep tools.
---

# mcp-siphon Triage Workflow (OpenClaw Skill)

Use this skill whenever an MCP tool call in OpenClaw (such as `github__list_issues`, `postgres__query`, or `ci__get_logs`) returns a sieved summary like:

```text
[mcp-siphon] Output sieved (~41.0 KB / ~10,493 tokens est.). Cached as out_<id> (TTL 30 min).
```

Instead of pulling the entire payload into your OpenClaw conversation context, follow this deterministic extraction workflow:

## 1. JSON Payloads (Issues, Rows, API Responses)
- Inspect the returned **Structure** and **Keys** list first.
- Run targeted JMESPath queries with `sieve_query(id, expr)`:
  - Find matching records: `[?state=='open'].{number: number, title: title}`
  - Rank or slice top rows: `sort_by(@, &total_spend)[-5:].{user: user, total: total_spend}`
  - Drill into one specific record: `[?number==\`437\`].{title: title, author: user.login, body: body}`
- Keep projections narrow (`{field1: field1, field2: field2}`) so every follow-up turn stays small.

## 2. Large Logs & Stack Traces
- Never slice from line 1 blindly.
- First locate failing lines and context with ReDoS-safe regex search:
  - `sieve_grep(id, pattern="ERROR|TypeError|Exception|FATAL", context_lines=4)`
- Then inspect surrounding lines with `sieve_slice(id, start, end)` if you need fuller trace context.

## 3. When Full Output Is Required
- Only call `sieve_raw(id)` when a summary and targeted queries genuinely cannot answer the question (for example, reviewing an entire config file or exact diff).

## 4. Report Efficiency
- At the end of a triage run, call `sieve_stats()` to verify net vs. gross tokens saved during the OpenClaw session.
