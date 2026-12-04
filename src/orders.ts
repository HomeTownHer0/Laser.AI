// Step 3d: the ordering rules, in plain code. The AI can only PROPOSE through these;
// the rules below decide what actually happens, and the AI cannot change them.
//
//   * The price comes from the parts list, never from whoever proposes the order.
//   * Supplier not on the approved list  -> BLOCKED (can never be placed, even with approval).
//   * Already an open order for that part -> refused (no double orders).
//   * Auto-ordering OFF (the default)     -> WAITING for a person to approve.
//   * Auto-ordering ON, approved supplier and total at or under the cap -> PLACED right away.
//   * Auto-ordering ON but over the cap   -> WAITING for a person to approve.
//   * A person approves -> sent to the (mock) supplier -> PLACED with an invoice number.
import type { DatabaseSync } from "node:sqlite";
import { sendOrderToMockSupplier } from "./mock-supplier.ts";

export interface Settings {
  auto_order_enabled: boolean;
  spending_cap_usd: number;
}

export function getSettings(db: DatabaseSync): Settings {
  const get = (k: string) => (db.prepare("SELECT setting_value FROM settings WHERE setting_key = ?").get(k) as any)?.setting_value;
  return { auto_order_enabled: get("auto_order_enabled") === "1", spending_cap_usd: Number(get("spending_cap_usd")) };
}

export function setAutoOrder(db: DatabaseSync, on: boolean): Settings {
  db.prepare("UPDATE settings SET setting_value = ? WHERE setting_key = 'auto_order_enabled'").run(on ? "1" : "0");
  return getSettings(db);
}

export function setSpendingCap(db: DatabaseSync, usd: number): Settings {
  if (!(usd >= 0)) throw new Error("The spending cap must be a number, 0 or more.");
  db.prepare("UPDATE settings SET setting_value = ? WHERE setting_key = 'spending_cap_usd'").run(String(usd));
  return getSettings(db);
}

const now = () => new Date().toISOString();

function placeWithSupplier(db: DatabaseSync, orderId: string, decidedBy: string) {
  const o = db.prepare(`
    SELECT o.*, s.payment_terms FROM orders o JOIN suppliers s ON s.supplier_id = o.supplier_id WHERE o.order_id = ?`).get(orderId) as any;
  const reply = sendOrderToMockSupplier(o);
  db.prepare(`
    UPDATE orders SET status = 'placed', decided_by = ?, decided_at = ?, supplier_confirmation = ?, invoice_number = ?
    WHERE order_id = ?`).run(decidedBy, now(), reply.confirmation, reply.invoice_number, orderId);
}

export function proposeOrder(
  db: DatabaseSync,
  p: { part_id: string; quantity: number; reason: string; data_used?: unknown; proposed_by: string },
) {
  if (!Number.isInteger(p.quantity) || p.quantity < 1) throw new Error("Quantity must be a whole number, 1 or more.");
  if (!p.reason?.trim()) throw new Error("Every order needs a reason.");

  const part = db.prepare(`
    SELECT p.*, s.is_approved, s.name AS supplier_name FROM parts p JOIN suppliers s ON s.supplier_id = p.supplier_id
    WHERE p.part_id = ?`).get(p.part_id) as any;
  if (!part) throw new Error(`Unknown part: ${p.part_id}`);

  const open = db.prepare("SELECT order_id FROM orders WHERE part_id = ? AND status = 'waiting_approval'").get(p.part_id) as any;
  if (open) throw new Error(`There is already an order waiting for approval for ${p.part_id}: ${open.order_id}. Approve or reject that one first.`);

  const settings = getSettings(db);
  const total = p.quantity * part.unit_price_usd;
  const orderCount = (db.prepare("SELECT COUNT(*) AS n FROM orders").get() as any).n as number;
  const orderId = `ORD-${String(orderCount + 1).padStart(4, "0")}-${p.part_id}`;

  let status: string;
  let statusReason: string;
  if (part.is_approved !== 1) {
    status = "blocked";
    statusReason = `Supplier ${part.supplier_id} is not on the approved list. Cannot be placed.`;
  } else if (!settings.auto_order_enabled) {
    status = "waiting_approval";
    statusReason = "Auto-ordering is off: every order waits for a person.";
  } else if (total > settings.spending_cap_usd) {
    status = "waiting_approval";
    statusReason = `Total $${total} is over the $${settings.spending_cap_usd} spending cap.`;
  } else {
    status = "waiting_approval"; // becomes 'placed' just below
    statusReason = `Auto-ordering is on, supplier approved, $${total} is within the $${settings.spending_cap_usd} cap.`;
  }

  db.prepare(`
    INSERT INTO orders (order_id, part_id, supplier_id, quantity, unit_price_usd, total_usd, reason, data_used,
                        proposed_by, proposed_at, status, status_reason, is_simulated)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`).run(
    orderId, part.part_id, part.supplier_id, p.quantity, part.unit_price_usd, total, p.reason.trim(),
    p.data_used === undefined ? null : JSON.stringify(p.data_used), p.proposed_by, now(), status, statusReason,
  );

  if (settings.auto_order_enabled && part.is_approved === 1 && total <= settings.spending_cap_usd) {
    placeWithSupplier(db, orderId, "auto");
  }
  return getOrder(db, orderId);
}

export function approveOrder(db: DatabaseSync, orderId: string, person: string) {
  if (!person?.trim()) throw new Error("Say who is approving.");
  const o = getOrder(db, orderId);
  if (!o) throw new Error(`No order ${orderId}`);
  if (o.status !== "waiting_approval") throw new Error(`Order ${orderId} is ${o.status}, not waiting for approval.`);
  const sup = db.prepare("SELECT is_approved FROM suppliers WHERE supplier_id = ?").get(o.supplier_id) as any;
  if (sup?.is_approved !== 1) throw new Error(`Supplier ${o.supplier_id} is not approved. Cannot place.`);
  placeWithSupplier(db, orderId, person.trim());
  return getOrder(db, orderId);
}

export function rejectOrder(db: DatabaseSync, orderId: string, person: string, note?: string) {
  const o = getOrder(db, orderId);
  if (!o) throw new Error(`No order ${orderId}`);
  if (o.status !== "waiting_approval") throw new Error(`Order ${orderId} is ${o.status}, not waiting for approval.`);
  db.prepare("UPDATE orders SET status = 'rejected', decided_by = ?, decided_at = ?, status_reason = ? WHERE order_id = ?")
    .run(person.trim(), now(), note?.trim() || "Rejected by a person.", orderId);
  return getOrder(db, orderId);
}

export function getOrder(db: DatabaseSync, orderId: string) {
  return db.prepare("SELECT * FROM orders WHERE order_id = ?").get(orderId) as any;
}

export function listOrders(db: DatabaseSync, status?: string) {
  return (status
    ? db.prepare("SELECT * FROM orders WHERE status = ? ORDER BY proposed_at").all(status)
    : db.prepare("SELECT * FROM orders ORDER BY proposed_at").all()) as any[];
}
