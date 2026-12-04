// Call one tool on one of our MCP servers, exactly as an AI app would, and print the answer.
//   npm run mcp:call -- laser-data get_gas_status
//   npm run mcp:call -- laser-orders propose_order '{"part_id":"SIM-N2-BUNDLE","quantity":1,...}'
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { join } from "node:path";

const SERVERS: Record<string, string> = { "laser-data": "mcp-server.ts", "laser-orders": "mcp-orders.ts" };
const [serverName, tool, json] = process.argv.slice(2);
if (!SERVERS[serverName] || !tool) {
  console.error("Use: npm run mcp:call -- <laser-data|laser-orders> <tool> ['{json arguments}']");
  process.exit(1);
}
const client = new Client({ name: "mcp-call", version: "0.1.0" });
await client.connect(new StdioClientTransport({
  command: process.execPath,
  args: ["--experimental-strip-types", "--no-warnings", join(import.meta.dirname, SERVERS[serverName])],
}));
const res: any = await client.callTool({ name: tool, arguments: json ? JSON.parse(json) : {} });
console.log(res.content[0].text);
await client.close();
if (res.isError) process.exitCode = 1;
