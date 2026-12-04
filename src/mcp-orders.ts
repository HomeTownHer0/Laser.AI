// Step 3e: the AI's ORDER PAD (a second, separate MCP server).
//
// It can do exactly two things:
//   * propose_order: write a proposed order, with its reason and the numbers used.
//     The rules in orders.ts decide what happens. With auto-ordering OFF (the default)
//     every proposal waits for a person.
//   * list_orders: see orders and their status.
// It can NOT approve, reject, change settings, or touch the machine. Approving is only
// possible from the command line by a person:  npm run orders -- approve <id> "Name"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { openDb } from "./db.ts";
import { getSettings, listOrders, proposeOrder } from "./orders.ts";

const db = openDb();
const server = new McpServer({ name: "laser-orders", version: "0.1.0" });
const answer = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });

server.registerTool(
  "propose_order",
  {
    title: "Propose an order",
    description:
      "Propose a consumables order to the (SIMULATED) supplier. You cannot approve it. Price comes from the parts list. " +
      "Unless auto-ordering is on and the total is within the cap, it waits for a person to approve. " +
      "Use the quantity from get_gas_status unless you have a clear reason, and put the numbers you used in data_used.",
    inputSchema: {
      part_id: z.string().describe("Part id from get_gas_status, e.g. SIM-N2-BUNDLE"),
      quantity: z.number().int().min(1).describe("Whole number of units"),
      reason: z.string().min(10).describe("Why, in plain words a shop manager understands"),
      data_used: z.record(z.string(), z.unknown()).describe("The numbers this decision is based on (stock, reorder point, incident, ...)"),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  async ({ part_id, quantity, reason, data_used }) => {
    try {
      const order = proposeOrder(db, { part_id, quantity, reason, data_used, proposed_by: "ai" });
      const next =
        order.status === "waiting_approval"
          ? `Waiting for a person. They approve with: npm run orders -- approve ${order.order_id} "Name"`
          : order.status === "placed"
            ? "Placed automatically (auto-ordering is on and it was within the cap)."
            : "Blocked. A person has to fix the cause first.";
      return answer({ order, next_step: next });
    } catch (e) {
      return { ...answer({ refused: (e as Error).message }), isError: true };
    }
  },
);

server.registerTool(
  "list_orders",
  {
    title: "List orders",
    description: "All orders (SIMULATED) with status: waiting_approval, placed, rejected or blocked. Also shows the auto-ordering switch and cap.",
    inputSchema: {},
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  async () => answer({ settings: getSettings(db), orders: listOrders(db) }),
);

await server.connect(new StdioServerTransport());
