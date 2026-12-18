import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

function buildGithubIssues() {
  return Array.from({ length: 50 }, (_, i) => {
    const id = i + 1;
    return {
      id: 10000 + id,
      number: 400 + id,
      title:
        id === 37
          ? "Race condition in worker pool shutdown"
          : `Issue #${id}: routine maintenance task`,
      state: id % 3 === 0 ? "closed" : "open",
      user: {
        login: id === 37 ? "alice-dev" : `contributor-${(id % 7) + 1}`,
        avatar_url: `https://avatars.githubusercontent.com/u/${1000 + id}?v=4`,
      },
      labels: [{ name: id === 37 ? "bug" : "triage" }],
      body:
        "Steps to reproduce:\n1. Start proxy\n2. Send concurrent requests\n" +
        "Additional diagnostic context and stack trace details. ".repeat(10),
    };
  });
}

function buildPostgresRows() {
  return Array.from({ length: 150 }, (_, i) => {
    const id = i + 1;
    return {
      user_id: `usr_${String(id).padStart(4, "0")}`,
      email: `user${id}@example.com`,
      plan: id % 5 === 0 ? "enterprise" : "pro",
      monthly_spend_usd: id === 112 ? 9850 : id === 44 ? 8400 : id === 89 ? 7900 : (id * 17) % 1200,
      last_active: "2026-12-18T12:00:00Z",
      metadata: { region: "us-east-1", flags: ["beta", "mcp-v2", "audit"] },
    };
  });
}

function buildCiLog() {
  const lines = [];
  for (let i = 1; i <= 250; i++) {
    lines.push(`[2026-12-18T19:00:${String(i % 60).padStart(2, "0")}Z] INFO  worker: compiling module_${i}.ts`);
  }
  for (let i = 0; i < 40; i++) {
    lines.push("    at Object.processBatch (/app/src/runner.ts:88:12)");
  }
  lines.push("[2026-12-18T19:04:12Z] ERROR worker: TypeError: Cannot read properties of undefined (reading 'cacheKey')");
  lines.push("    at SieveRouter.resolve (/app/src/router.ts:142:21)");
  lines.push("    at async main (/app/src/index.ts:39:5)");
  for (let i = 251; i <= 500; i++) {
    lines.push(`[2026-12-18T19:05:${String(i % 60).padStart(2, "0")}Z] INFO  cleanup: releasing handle_${i}`);
  }
  return lines.join("\n");
}

function buildStudentRecords() {
  const lines = [];
  for (let i = 1; i <= 150; i++) {
    const name =
      i === 23 || i === 118
        ? "alex_mercer"
        : `student_first_${i}_last_${(i * 3) % 97}`;
    const recommender = `prof_${(i % 12) + 1}`;
    const notes = "Academic transcript verified; extracurricular summary attached. ".repeat(2);
    lines.push(`id=${i} | name=${name} | gpa=${(2.5 + (i % 15) * 0.1).toFixed(2)} | recommender=${recommender} | ${notes}`);
  }
  return lines.join("\n");
}

const server = new Server(
  { name: "mcpmark-workload-server", version: "0.1.0" },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "list_issues",
      description: "List GitHub issues (large JSON payload)",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "query_users",
      description: "Query PostgreSQL users table (large JSON payload)",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "get_ci_log",
      description: "Fetch CI build log (large repetitive text log)",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "read_students",
      description: "Read 150 student records (filesystem-style text dump)",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "health_ping",
      description: "Small control tool call",
      inputSchema: { type: "object", properties: {} },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  switch (req.params.name) {
    case "list_issues":
      return {
        content: [{ type: "text", text: JSON.stringify(buildGithubIssues()) }],
      };
    case "query_users":
      return {
        content: [{ type: "text", text: JSON.stringify(buildPostgresRows()) }],
      };
    case "get_ci_log":
      return {
        content: [{ type: "text", text: buildCiLog() }],
      };
    case "read_students":
      return {
        content: [{ type: "text", text: buildStudentRecords() }],
      };
    case "health_ping":
      return {
        content: [{ type: "text", text: "ok" }],
      };
    default:
      return {
        content: [{ type: "text", text: `Unknown tool: ${req.params.name}` }],
        isError: true,
      };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
