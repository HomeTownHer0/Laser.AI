// Checks every ordering rule on a THROW-AWAY COPY of the database (the real one is not touched).
// Run it with:  npm run orders:test
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const copy = join(mkdtempSync(join(tmpdir(), "laser-orders-test-")), "laser.db");
copyFileSync(join(import.meta.dirname, "..", "data", "laser.db"), copy);
process.env.LASER_DB = copy;

const { openDb } = await import("./db.ts");
const o = await import("./orders.ts");
const db = openDb();
db.exec("DELETE FROM orders");

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `   -> ${detail}` : ""}`);
  ok ? passed++ : failed++;
}
function throws(fn: () => unknown): string | null {
  try { fn(); return null; } catch (e) { return (e as Error).message; }
}

const N2 = "SIM-N2-BUNDLE";
const s0 = o.getSettings(db);
check("Auto-ordering starts OFF", s0.auto_order_enabled === false);
check("Spending cap starts at $500", s0.spending_cap_usd === 500);

// 1. Auto OFF: even a small order waits.
const a = o.proposeOrder(db, { part_id: N2, quantity: 1, reason: "test", proposed_by: "ai" });
check("Auto OFF: 1 bundle ($380) waits for approval", a.status === "waiting_approval", a.status_reason);
check("Price comes from the parts list", a.unit_price_usd === 380 && a.total_usd === 380);

// 2. No double orders.
const dup = throws(() => o.proposeOrder(db, { part_id: N2, quantity: 1, reason: "again", proposed_by: "ai" }));
check("Second order for the same part is refused while one waits", dup !== null, dup ?? "");

// 3. A person approves -> placed with invoice.
const ap = o.approveOrder(db, a.order_id, "Mr C");
check("Person approves -> placed with an invoice", ap.status === "placed" && /^SIM-INV-/.test(ap.invoice_number), ap.invoice_number);
check("Approval records who approved", ap.decided_by === "Mr C");

// 4. Reject.
const r = o.proposeOrder(db, { part_id: N2, quantity: 1, reason: "test reject", proposed_by: "ai" });
const rj = o.rejectOrder(db, r.order_id, "Mr C", "Not needed");
check("Person rejects -> rejected, never sent", rj.status === "rejected" && rj.invoice_number === null);
check("A rejected order cannot be approved later", throws(() => o.approveOrder(db, r.order_id, "Mr C")) !== null);

// 5. Auto ON: under cap goes straight out, over cap still waits.
o.setAutoOrder(db, true);
const auto1 = o.proposeOrder(db, { part_id: N2, quantity: 1, reason: "auto test", proposed_by: "ai" });
check("Auto ON: 1 bundle ($380, under $500) is placed by itself", auto1.status === "placed" && auto1.decided_by === "auto");
const auto2 = o.proposeOrder(db, { part_id: N2, quantity: 2, reason: "over cap test", proposed_by: "ai" });
check("Auto ON: 2 bundles ($760, over $500) still waits", auto2.status === "waiting_approval", auto2.status_reason);
o.rejectOrder(db, auto2.order_id, "Mr C", "test cleanup");

// 6. Unapproved supplier: blocked, and approval cannot override it.
db.prepare("UPDATE parts SET supplier_id = 'SIM-SUP-B' WHERE part_id = ?").run(N2);
const b = o.proposeOrder(db, { part_id: N2, quantity: 1, reason: "unapproved supplier test", proposed_by: "ai" });
check("Unapproved supplier: blocked even with auto ON", b.status === "blocked", b.status_reason);
check("A blocked order cannot be approved", throws(() => o.approveOrder(db, b.order_id, "Mr C")) !== null);

// 7. Bad input.
check("Quantity 0 is refused", throws(() => o.proposeOrder(db, { part_id: N2, quantity: 0, reason: "x", proposed_by: "ai" })) !== null);
check("Order without a reason is refused", throws(() => o.proposeOrder(db, { part_id: N2, quantity: 1, reason: " ", proposed_by: "ai" })) !== null);
check("Unknown part is refused", throws(() => o.proposeOrder(db, { part_id: "NOPE", quantity: 1, reason: "x", proposed_by: "ai" })) !== null);

db.close();
console.log(`\n${passed} passed, ${failed} failed. (Ran on a throw-away copy; data/laser.db was not changed.)`);
process.exitCode = failed ? 1 : 0;
