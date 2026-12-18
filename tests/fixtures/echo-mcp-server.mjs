import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const server = new Server(
  { name: "echo-mock-server", version: "0.1.0" },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "small_ping",
      description: "Returns pong",
      inputSchema: { type: "object", properties: {} },
    },
    {
      name: "big_json",
      description: "Returns a large minified JSON array",
      inputSchema: { type: "object", properties: {} },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  if (req.params.name === "small_ping") {
    return { content: [{ type: "text", text: "pong" }] };
  }
  if (req.params.name === "big_json") {
    const data = Array.from({ length: 80 }, (_, i) => ({
      id: i + 1,
      title: `Item ${i + 1}`,
      description: "Verbose payload ".repeat(15),
    }));
    return { content: [{ type: "text", text: JSON.stringify(data) }] };
  }
  return {
    content: [{ type: "text", text: `Unknown tool: ${req.params.name}` }],
    isError: true,
  };
});

const transport = new StdioServerTransport();
await server.connect(transport);
