// Test the MCP server the same way an AI app uses it: start it, list its tools, call each one.
// Run it with:  npm run mcp:test
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { join } from "node:path";

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["--experimental-strip-types", "--no-warnings", join(import.meta.dirname, "mcp-server.ts")],
});
const client = new Client({ name: "mcp-test", version: "0.1.0" });
await client.connect(transport);

const { tools } = await client.listTools();
console.log(`The server offers ${tools.length} tools:`);
for (const t of tools) console.log(`  - ${t.name.padEnd(20)} read-only: ${t.annotations?.readOnlyHint === true ? "yes" : "NO"}`);

const show = async (name: string, args: Record<string, unknown> = {}, maxLines = 25) => {
  const res: any = await client.callTool({ name, arguments: args });
  const lines = res.content[0].text.split("\n");
  console.log(`\n=== ${name} ${JSON.stringify(args)} (${lines.length} lines${lines.length > maxLines ? `, first ${maxLines} shown` : ""})`);
  console.log(lines.slice(0, maxLines).join("\n"));
};

await show("get_overview");
await show("list_gas_incidents", {}, 12);
await show("get_gas_status", {}, 60);
await show("list_program_runs", {}, 5);
await show("list_alarms", { gas_only: true, limit: 2 });
await client.close();
