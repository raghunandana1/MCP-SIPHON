# Benchmarks

## 1. Deterministic Stdio Workload Benchmark (Zero API Keys Required)

`benchmarks/run-benchmark.mjs` spawns both a baseline `stdio` MCP server (`benchmarks/workload-server.mjs`) and the compiled `mcp-siphon` proxy (`dist/index.js`), runs 4 MCPMark-style oversized-output scenarios (GitHub issues JSON, Postgres rows JSON, repetitive CI logs, and a 150-record student dump), executes the exact `sieve_query` / `sieve_grep` follow-up to retrieve the target answer, and verifies correctness + net token savings:

```bash
npm run build
npm run benchmark
```

> Note: This deterministic suite measures **payload reduction, retrieval correctness, and stdio latency** without an LLM in the loop.

---

## 2. Live LLM Accuracy Benchmark with MCPMark (`arXiv:2509.24002`)

To measure live model **Pass@1 accuracy** alongside token savings using [eval-sys/mcpmark](https://github.com/eval-sys/mcpmark):

1. Clone and install MCPMark:
   ```bash
   git clone https://github.com/eval-sys/mcpmark.git
   cd mcpmark
   pip install -e .
   ```
2. Set your LLM provider key in `.mcp_env` (e.g. `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, or `GEMINI_API_KEY`). No external GitHub/Notion account is needed for the `filesystem` suite.
3. Run baseline (`--task-suite easy` or `standard`):
   ```bash
   python -m pipeline --exp-name baseline --mcp filesystem --task-suite easy --models gpt-4.1-mini --k 1
   ```
4. To compare with `mcp-siphon`, wrap the `MCPStdioServer` command in `mcpmark/src/agents/mcpmark_agent.py` to launch `node /path/to/mcp-siphon/dist/index.js --config <generated-mcp.json>` and re-run with `--exp-name sieved`.
