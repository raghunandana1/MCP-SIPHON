import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const API_KEY = process.env.GEMINI_API_KEY;
const MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const MAX_TURNS = 8;

if (!API_KEY) {
  console.error("Error: GEMINI_API_KEY environment variable is required.");
  process.exit(1);
}

function sanitizeSchema(schema) {
  if (!schema || typeof schema !== "object") return { type: "OBJECT", properties: {} };
  const out = {};
  if (schema.type) out.type = String(schema.type).toUpperCase();
  if (schema.description) out.description = schema.description;
  if (Array.isArray(schema.required)) out.required = schema.required;
  if (schema.properties && typeof schema.properties === "object") {
    out.properties = {};
    for (const [k, v] of Object.entries(schema.properties)) {
      out.properties[k] = sanitizeSchema(v);
    }
  }
  return out;
}

async function callGemini(contents, functionDeclarations) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent?key=${encodeURIComponent(API_KEY)}`;
  const body = {
    contents,
    tools: [{ functionDeclarations }],
    generationConfig: { temperature: 0 },
  };

  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status >= 500 || res.status === 429) {
          throw new Error(`Retryable Gemini API error (${res.status}): ${JSON.stringify(data)}`);
        }
        throw new Error(`Gemini API error (${res.status}): ${JSON.stringify(data)}`);
      }
      return data;
    } catch (err) {
      lastErr = err;
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      }
    }
  }
  throw lastErr;
}

function extractText(result) {
  return result.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

async function runAgentTask(client, functionDeclarations, prompt, verify) {
  const contents = [{ role: "user", parts: [{ text: prompt }] }];
  let promptTokens = 0;
  let totalTokens = 0;
  let turns = 0;
  let toolCalls = 0;
  const t0 = performance.now();

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    turns++;
    const data = await callGemini(contents, functionDeclarations);
    const usage = data.usageMetadata || {};
    promptTokens += usage.promptTokenCount || 0;
    totalTokens += usage.totalTokenCount || 0;

    const candidate = data.candidates?.[0];
    const parts = candidate?.content?.parts || [];
    contents.push({ role: "model", parts });

    const fnCalls = parts.filter((p) => p.functionCall);
    if (fnCalls.length === 0) {
      const answer = parts
        .filter((p) => typeof p.text === "string")
        .map((p) => p.text)
        .join("\n");
      return {
        passed: verify(answer),
        answer: answer.trim(),
        promptTokens,
        totalTokens,
        turns,
        toolCalls,
        elapsedMs: Math.round(performance.now() - t0),
      };
    }

    const responseParts = [];
    for (const part of fnCalls) {
      toolCalls++;
      const { name, args } = part.functionCall;
      const toolRes = await client.callTool({
        name,
        arguments: args || {},
      });
      responseParts.push({
        functionResponse: {
          name,
          response: { output: extractText(toolRes) },
        },
      });
    }
    contents.push({ role: "user", parts: responseParts });
  }

  return {
    passed: false,
    answer: "(max turns exceeded)",
    promptTokens,
    totalTokens,
    turns,
    toolCalls,
    elapsedMs: Math.round(performance.now() - t0),
  };
}

function parseJsonAnswer(ans) {
  const cleaned = ans
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return null;
  }
}

const TASKS = [
  {
    name: "GitHub Issue #437",
    rawTool: "list_issues",
    sieveTool: "bench__list_issues",
    prompt: (tool) =>
      `Call the tool "${tool}" and find issue number 437. Reply ONLY with JSON matching {"title": string, "author": string}.`,
    verify: (ans) => {
      const obj = parseJsonAnswer(ans);
      return (
        obj?.title === "Race condition in worker pool shutdown" &&
        obj?.author === "alice-dev"
      );
    },
  },
  {
    name: "Postgres Top Spender",
    rawTool: "query_users",
    sieveTool: "bench__query_users",
    prompt: (tool) =>
      `Call the tool "${tool}" and find the highest-spending user. Reply ONLY with JSON matching {"user_id": string, "monthly_spend_usd": number}.`,
    verify: (ans) => {
      const obj = parseJsonAnswer(ans);
      return obj?.user_id === "usr_0112" && Number(obj?.monthly_spend_usd) === 9850;
    },
  },
  {
    name: "CI Log TypeError",
    rawTool: "get_ci_log",
    sieveTool: "bench__get_ci_log",
    prompt: (tool) =>
      `Call the tool "${tool}", locate the TypeError, and reply ONLY with JSON matching {"function": string, "property": string} (e.g. function name and missing property name).`,
    verify: (ans) => {
      const obj = parseJsonAnswer(ans);
      return (
        typeof obj?.function === "string" &&
        (obj.function.includes("SieveRouter.resolve") ||
          obj.function.includes("router.ts")) &&
        obj?.property === "cacheKey"
      );
    },
  },
  {
    name: "Student Duplicate Name",
    rawTool: "read_students",
    sieveTool: "bench__read_students",
    prompt: (tool) =>
      `Call the tool "${tool}" and find the two student IDs sharing the name "alex_mercer". Reply ONLY with JSON matching {"ids": number[]}.`,
    verify: (ans) => {
      const obj = parseJsonAnswer(ans);
      if (!Array.isArray(obj?.ids)) return false;
      const sorted = [...obj.ids].map(Number).sort((a, b) => a - b);
      return sorted.length === 2 && sorted[0] === 23 && sorted[1] === 118;
    },
  },
];

async function main() {
  const workloadPath = resolve("benchmarks/workload-server.mjs");
  const cliPath = resolve("dist/index.js");

  const tempDir = mkdtempSync(join(tmpdir(), "mcp-siphon-llm-"));
  const configPath = join(tempDir, "mcp.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      mcpServers: {
        bench: { command: process.execPath, args: [workloadPath] },
      },
    })
  );

  const rawClient = new Client(
    { name: "llm-eval-raw", version: "0.1.0" },
    { capabilities: {} }
  );
  await rawClient.connect(
    new StdioClientTransport({ command: process.execPath, args: [workloadPath] })
  );

  const sieveClient = new Client(
    { name: "llm-eval-siphon", version: "0.1.0" },
    { capabilities: {} }
  );
  await sieveClient.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [cliPath, "--config", configPath, "--threshold", "2000"],
    })
  );

  try {
    const rawDecls = (await rawClient.listTools()).tools.map((t) => ({
      name: t.name,
      description: t.description || "",
      parameters: sanitizeSchema(t.inputSchema),
    }));
    const sieveDecls = (await sieveClient.listTools()).tools.map((t) => ({
      name: t.name,
      description: t.description || "",
      parameters: sanitizeSchema(t.inputSchema),
    }));

    const rows = [];
    let baseTotal = 0;
    let siphonTotal = 0;
    let basePass = 0;
    let siphonPass = 0;

    for (const task of TASKS) {
      const baseRes = await runAgentTask(
        rawClient,
        rawDecls,
        task.prompt(task.rawTool),
        task.verify
      );
      const siphonRes = await runAgentTask(
        sieveClient,
        sieveDecls,
        task.prompt(task.sieveTool),
        task.verify
      );

      if (baseRes.passed) basePass++;
      if (siphonRes.passed) siphonPass++;
      baseTotal += baseRes.totalTokens;
      siphonTotal += siphonRes.totalTokens;

      const savedPct = (
        ((baseRes.totalTokens - siphonRes.totalTokens) / baseRes.totalTokens) *
        100
      ).toFixed(1);

      rows.push({
        Task: task.name,
        "Base Pass": baseRes.passed ? "PASS" : "FAIL",
        "Base Tokens": baseRes.totalTokens,
        "Base Turns": baseRes.turns,
        "Siphon Pass": siphonRes.passed ? "PASS" : "FAIL",
        "Siphon Tokens": siphonRes.totalTokens,
        "Siphon Turns": siphonRes.turns,
        "Reported Saved": `${savedPct}%`,
      });
    }

    const overallSaved = (((baseTotal - siphonTotal) / baseTotal) * 100).toFixed(
      1
    );
    console.log(`\n=== Live LLM Accuracy Benchmark (${MODEL}) ===`);
    console.table(rows);
    console.log(
      `Baseline Pass@1: ${basePass}/${TASKS.length} (${baseTotal} API-reported tokens) | mcp-siphon Pass@1: ${siphonPass}/${TASKS.length} (${siphonTotal} API-reported tokens) | Overall API-Reported Tokens Saved: ${overallSaved}%\n`
    );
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
