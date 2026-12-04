// Step 3a: load the SIMULATED stockroom (suppliers, parts, stock on the shelf)
// from data/sim/stockroom.json into the database.
// Run it with:  npm run stockroom
// Safe to run again: it updates the rows to match the file.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { openDb } from "./db.ts";

const FILE = join(import.meta.dirname, "..", "data", "sim", "stockroom.json");
const sim = JSON.parse(readFileSync(FILE, "utf8"));
const now = new Date().toISOString();

const db = openDb();
const upsertSupplier = db.prepare(`
  INSERT INTO suppliers (supplier_id, name, is_approved, payment_terms, is_simulated) VALUES (?, ?, ?, ?, 1)
  ON CONFLICT (supplier_id) DO UPDATE SET name = excluded.name, is_approved = excluded.is_approved,
    payment_terms = excluded.payment_terms, is_simulated = 1`);
const upsertPart = db.prepare(`
  INSERT INTO parts (part_id, name, category, unit, unit_price_usd, life_beam_on_hours, lead_time_days,
                     safety_stock, supplier_id, is_simulated)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  ON CONFLICT (part_id) DO UPDATE SET name = excluded.name, category = excluded.category, unit = excluded.unit,
    unit_price_usd = excluded.unit_price_usd, life_beam_on_hours = excluded.life_beam_on_hours,
    lead_time_days = excluded.lead_time_days, safety_stock = excluded.safety_stock,
    supplier_id = excluded.supplier_id, is_simulated = 1`);
const upsertStock = db.prepare(`
  INSERT INTO stock (part_id, on_hand, counted_at, is_simulated) VALUES (?, ?, ?, 1)
  ON CONFLICT (part_id) DO UPDATE SET on_hand = excluded.on_hand, counted_at = excluded.counted_at, is_simulated = 1`);

db.exec("BEGIN");
// The file is the master list: parts no longer in it are taken out of the database.
const keep: string[] = sim.parts.map((p: any) => p.part_id);
const marks = keep.map(() => "?").join(", ");
db.prepare(`DELETE FROM stock WHERE part_id NOT IN (${marks})`).run(...keep);
db.prepare(`DELETE FROM parts WHERE part_id NOT IN (${marks})`).run(...keep);
for (const s of sim.suppliers) upsertSupplier.run(s.supplier_id, s.name, s.is_approved, s.payment_terms);
for (const p of sim.parts) {
  upsertPart.run(p.part_id, p.name, p.category, p.unit, p.unit_price_usd, p.life_beam_on_hours,
                 p.lead_time_days, p.safety_stock, p.supplier_id);
  upsertStock.run(p.part_id, p.on_hand, now);
}
db.exec("COMMIT");

// Show what is in the stockroom now.
console.log("STOCKROOM (all SIMULATED)\n");
console.log("Suppliers:");
for (const s of db.prepare("SELECT * FROM suppliers ORDER BY supplier_id").all() as any[]) {
  console.log(`  ${s.supplier_id.padEnd(10)} ${s.name.padEnd(22)} ${s.is_approved ? "APPROVED" : "not approved"}   ${s.payment_terms}`);
}
console.log("\nParts:");
console.log("  part             name                                     price   life(h)  delivery  min spare  on shelf  supplier");
const parts = db.prepare(`
  SELECT p.*, s.on_hand FROM parts p JOIN stock s ON s.part_id = p.part_id ORDER BY p.category, p.part_id`).all() as any[];
for (const p of parts) {
  console.log(`  ${p.part_id.padEnd(15)}  ${p.name.padEnd(39)}  $${String(p.unit_price_usd).padStart(4)}  ${String(p.life_beam_on_hours).padStart(7)}  ${String(p.lead_time_days).padStart(5)} d  ${String(p.safety_stock).padStart(9)}  ${String(p.on_hand).padStart(8)}  ${p.supplier_id}`);
}
db.close();
