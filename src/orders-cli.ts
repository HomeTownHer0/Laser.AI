// The person's side of ordering: see orders, approve or reject them, flip the auto switch.
//
//   npm run orders                                   list all orders and the settings
//   npm run orders -- approve <order_id> "Your Name"
//   npm run orders -- reject  <order_id> "Your Name" "why"
//   npm run orders -- propose <part_id> <quantity> "reason"     (a person proposing by hand)
//   npm run orders -- auto on | auto off             auto-ordering switch (OFF by default)
//   npm run orders -- cap <dollars>                  spending cap for auto-ordering
import { openDb } from "./db.ts";
import { approveOrder, getSettings, listOrders, proposeOrder, rejectOrder, setAutoOrder, setSpendingCap } from "./orders.ts";

const db = openDb();
const [cmd, a, b, c] = process.argv.slice(2);

function printOrder(o: any) {
  console.log(`${o.order_id}   ${o.status.toUpperCase()}`);
  console.log(`  ${o.quantity} x ${o.part_id} @ $${o.unit_price_usd} = $${o.total_usd}   supplier ${o.supplier_id}   (SIMULATED)`);
  console.log(`  Proposed by ${o.proposed_by} at ${o.proposed_at.slice(0, 19).replace("T", " ")} UTC`);
  console.log(`  Reason: ${o.reason}`);
  console.log(`  Status: ${o.status_reason ?? ""}`);
  if (o.decided_by) console.log(`  Decided by ${o.decided_by} at ${o.decided_at.slice(0, 19).replace("T", " ")} UTC`);
  if (o.invoice_number) console.log(`  Supplier: ${o.supplier_confirmation}\n  Invoice:  ${o.invoice_number}`);
  console.log("");
}

function printSettings() {
  const s = getSettings(db);
  console.log(`Auto-ordering: ${s.auto_order_enabled ? "ON" : "OFF (every order waits for a person)"}   Spending cap: $${s.spending_cap_usd}\n`);
}

try {
  switch (cmd) {
    case undefined:
    case "list": {
      printSettings();
      const orders = listOrders(db);
      if (orders.length === 0) console.log("No orders yet.");
      orders.forEach(printOrder);
      break;
    }
    case "approve":
      printOrder(approveOrder(db, a, b));
      break;
    case "reject":
      printOrder(rejectOrder(db, a, b, c));
      break;
    case "propose":
      printOrder(proposeOrder(db, { part_id: a, quantity: Number(b), reason: c, proposed_by: "person (command line)" }));
      break;
    case "auto":
      if (a !== "on" && a !== "off") throw new Error("Use: auto on  or  auto off");
      setAutoOrder(db, a === "on");
      printSettings();
      break;
    case "cap":
      setSpendingCap(db, Number(a));
      printSettings();
      break;
    default:
      throw new Error(`Unknown command: ${cmd}`);
  }
} catch (e) {
  console.error(`Not done: ${(e as Error).message}`);
  process.exitCode = 1;
}
db.close();
