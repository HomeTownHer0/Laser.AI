// Test the order pad the way an AI app uses it, on a THROW-AWAY COPY of the database.
// Run it with:  npm run mcp:orders:test
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const copy = join(mkdtempSync(join(tmpdir(), "laser-mcp-orders-test-")), "laser.db");
copyFileSync(join(import.meta.dirname, "..", "data", "laser.db"), copy);

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["--experimental-strip-types", "--no-warnings", join(import.meta.dirname, "mcp-orders.ts")],
  env: { ...process.env, LASER_DB: copy } as Record<string, string>,
});
const client = new Client({ name: "mcp-orders-test", version: "0.1.0" });
await client.connect(transport);

const { tools } = await client.listTools();
console.log(`Order pad tools: ${tools.map((t) => t.name).join(", ")}`);
console.log(`Has an approve tool? ${tools.some((t) => /approve/i.test(t.name)) ? "YES (wrong!)" : "no (correct)"}\n`);

const res: any = await client.callTool({
  name: "propose_order",
  arguments: { part_id: "SIM-N2-BUNDLE", quantity: 1, reason: "Test: stock at reorder point after a nitrogen pressure incident.", data_used: { on_hand: 1, reorder_point: 1.117 } },
});
const out = JSON.parse(res.content[0].text);
console.log(`propose_order -> status: ${out.order.status}`);
console.log(`  ${out.order.status_reason}`);
console.log(`  next: ${out.next_step}`);
await client.close();
console.log("\n(Ran on a throw-away copy; data/laser.db was not changed.)");
