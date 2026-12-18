import { execSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

function estimateTokens(text) {
  return Math.ceil(text.length / 4);
}

function extractCacheId(summaryText) {
  const match = summaryText.match(/Cached as (out_[0-9a-f]+)/);
  if (!match) {
    throw new Error(`Expected cache ID in summary, got:\n${summaryText}`);
  }
  return match[1];
}

function extractText(result) {
  return result.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.ceil((p / 100) * sorted.length) - 1
  );
  return sorted[idx];
}

const ITERATIONS = 15;

const SCENARIOS = [
  {
    name: "GitHub Issues (50 items JSON)",
    rawTool: "list_issues",
    sieveTool: "bench__list_issues",
    followUp: (id) => ({
      name: "sieve_query",
      arguments: {
        id,
        expr: "[?number==`437`].{number: number, title: title, author: user.login}",
      },
    }),
    verify: (text) =>
      text.includes("Race condition in worker pool shutdown") &&
      text.includes("alice-dev"),
  },
  {
    name: "Postgres Query (150 rows JSON)",
    rawTool: "query_users",
    sieveTool: "bench__query_users",
    followUp: (id) => ({
      name: "sieve_query",
      arguments: {
        id,
        expr: "sort_by(@, &monthly_spend_usd)[-3:].{user_id: user_id, spend: monthly_spend_usd}",
      },
    }),
    verify: (text) => text.includes("usr_0112") && text.includes("9850"),
  },
  {
    name: "CI Build Log (543 lines w/ repeats)",
    rawTool: "get_ci_log",
    sieveTool: "bench__get_ci_log",
    followUp: (id) => ({
      name: "sieve_grep",
      arguments: {
        id,
        pattern: "TypeError",
        context_lines: 2,
      },
    }),
    verify: (text) =>
      text.includes("SieveRouter.resolve") && text.includes("cacheKey"),
  },
  {
    name: "Student Records (150 rows text)",
    rawTool: "read_students",
    sieveTool: "bench__read_students",
    followUp: (id) => ({
      name: "sieve_grep",
      arguments: {
        id,
        pattern: "alex_mercer",
        context_lines: 0,
      },
    }),
    verify: (text) => text.includes("id=23") && text.includes("id=118"),
  },
];

async function main() {
  const workloadPath = resolve("benchmarks/workload-server.mjs");
  const cliPath = resolve("dist/index.js");

  const tempDir = mkdtempSync(join(tmpdir(), "mcp-sieve-bench-"));
  const configPath = join(tempDir, "mcp.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      mcpServers: {
        bench: {
          command: process.execPath,
          args: [workloadPath],
        },
      },
    })
  );

  const rawClient = new Client(
    { name: "bench-raw", version: "0.1.0" },
    { capabilities: {} }
  );
  await rawClient.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [workloadPath],
    })
  );

  const sieveTransport = new StdioClientTransport({
    command: process.execPath,
    args: [cliPath, "--config", configPath, "--threshold", "2000"],
  });
  const sieveClient = new Client(
    { name: "bench-siphon", version: "0.1.0" },
    { capabilities: {} }
  );
  await sieveClient.connect(sieveTransport);

  function readProxyRssBytes() {
    const pid = sieveTransport.pid;
    if (!pid) return 0;
    try {
      const kb = Number(
        execSync(`ps -o rss= -p ${pid}`, { encoding: "utf8" }).trim()
      );
      return Number.isFinite(kb) ? kb * 1024 : 0;
    } catch {
      return 0;
    }
  }

  try {
    const rows = [];
    let totalRawTokens = 0;
    let totalNetSieveTokens = 0;
    let naivePassCount = 0;
    let proxyPeakRssBytes = readProxyRssBytes();

    for (const sc of SCENARIOS) {
      const rawRes = await rawClient.callTool({
        name: sc.rawTool,
        arguments: {},
      });
      const rawText = extractText(rawRes);
      const rawTokens = estimateTokens(rawText);

      const latencies = [];
      let summaryTokens = 0;
      let followTokens = 0;
      let followText = "";

      for (let i = 0; i < ITERATIONS; i++) {
        const t1 = performance.now();
        const sievedRes = await sieveClient.callTool({
          name: sc.sieveTool,
          arguments: {},
        });
        const summaryText = extractText(sievedRes);
        const cacheId = extractCacheId(summaryText);
        const followRes = await sieveClient.callTool(sc.followUp(cacheId));
        const elapsed = performance.now() - t1;
        latencies.push(elapsed);

        if (i === 0) {
          summaryTokens = estimateTokens(summaryText);
          followText = extractText(followRes);
          followTokens = estimateTokens(followText);
        }

        if (i === ITERATIONS - 1) {
          const proxyRss = readProxyRssBytes();
          if (proxyRss > proxyPeakRssBytes) proxyPeakRssBytes = proxyRss;
        }
      }

      if (!sc.verify(followText)) {
        throw new Error(
          `Verification failed for scenario "${sc.name}":\n${followText}`
        );
      }

      const netTokens = summaryTokens + followTokens;
      const savedPct = (((rawTokens - netTokens) / rawTokens) * 100).toFixed(1);

      // Compare against naive head-truncation at the same token budget
      const naiveHead = rawText.slice(0, netTokens * 4);
      const naivePass = sc.verify(naiveHead);
      if (naivePass) naivePassCount++;

      latencies.sort((a, b) => a - b);
      const p50 = percentile(latencies, 50).toFixed(1);
      const p95 = percentile(latencies, 95).toFixed(1);
      const p99 = percentile(latencies, 99).toFixed(1);

      totalRawTokens += rawTokens;
      totalNetSieveTokens += netTokens;

      rows.push({
        Scenario: sc.name,
        "Raw Tokens": rawTokens,
        "Net Tokens": netTokens,
        "Net Saved": `${savedPct}%`,
        "p50/p95/p99 ms": `${p50}/${p95}/${p99}`,
        "Naive Trunc": naivePass ? "PASS" : "FAIL",
        "mcp-siphon": "PASS",
      });
    }

    const pingRes = await sieveClient.callTool({
      name: "bench__health_ping",
      arguments: {},
    });
    if (extractText(pingRes) !== "ok") {
      throw new Error("Small pass-through check failed");
    }

    const sieveToolList = await sieveClient.listTools();
    const helperSchemas = sieveToolList.tools.filter((t) =>
      t.name.startsWith("sieve_")
    );
    const helperSchemaTokens = estimateTokens(JSON.stringify(helperSchemas));

    const statsRes = await sieveClient.callTool({
      name: "sieve_stats",
      arguments: {},
    });

    const overallSavedPct = (
      ((totalRawTokens - totalNetSieveTokens) / totalRawTokens) *
      100
    ).toFixed(1);

    console.log(
      `\n=== mcp-siphon Deterministic Stdio Benchmark (${ITERATIONS} iters/scenario) ===`
    );
    console.log(
      `Note: chars/4 estimate, scripted 1-shot retrieval; helper schema overhead = ~${helperSchemaTokens} tokens/request (${helperSchemas.length} sieve_* tools)`
    );
    console.table(rows);
    console.log(
      `Total Raw: ${totalRawTokens} | Total Net: ${totalNetSieveTokens} (${overallSavedPct}% saved) | Naive Truncation: ${naivePassCount}/${SCENARIOS.length} | mcp-siphon: ${SCENARIOS.length}/${SCENARIOS.length}`
    );
    console.log(
      `mcp-siphon Proxy Peak RSS: ${(proxyPeakRssBytes / (1024 * 1024)).toFixed(1)} MB (pid=${sieveTransport.pid ?? "unknown"})\n`
    );
    console.log(extractText(statsRes));
  } finally {
    await rawClient.close();
    await sieveClient.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
