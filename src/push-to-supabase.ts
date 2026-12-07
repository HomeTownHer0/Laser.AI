// Step 4: copy everything from the Mac logbook (data/laser.db) to Supabase,
// then count both sides to prove nothing was lost.
// Run it with:  npm run push:supabase   (after npm run setup:supabase)
// Safe to run again: rows already online are updated to match the Mac, nothing is doubled.
import { join } from "node:path";
import pg from "pg";
import { openDbReadOnly } from "./db.ts";
import { sslOptions } from "./supabase.ts";

process.loadEnvFile(join(import.meta.dirname, "..", ".env"));
const env = process.env;

// Parents before children, so every link (e.g. reading -> machine) already exists.
const TABLES: [string, string][] = [
  ["machines", "machine_id"], ["signals", "node_id"], ["suppliers", "supplier_id"], ["settings", "setting_key"],
  ["signal_readings", "reading_id"], ["alarm_events", "event_id"], ["program_runs", "run_id"],
  ["gas_incidents", "incident_id"], ["stops", "stop_id"], ["parts", "part_id"], ["stock", "part_id"], ["orders", "order_id"],
];
// Tables our builders rebuild from scratch: online copies are cleared per machine first,
// so a stop or run that no longer exists on the Mac does not linger online.
// (Rows made from live Docker data have ids starting with "live:" and are left alone.)
const REBUILT: [string, string][] = [["program_runs", "run_id"], ["gas_incidents", "incident_id"], ["stops", "stop_id"]];

const local = openDbReadOnly();
const online = new pg.Client({
  host: env.SUPABASE_DB_HOST, port: Number(env.SUPABASE_DB_PORT), user: env.SUPABASE_DB_USER,
  database: env.SUPABASE_DB_NAME, password: env.SUPABASE_DB_PASSWORD, ssl: sslOptions(env.SUPABASE_DB_HOST),
});
await online.connect();

await online.query("BEGIN");
for (const [table, key] of REBUILT) await online.query(`DELETE FROM ${table} WHERE ${key} NOT LIKE 'live:%'`);
for (const [table, key] of TABLES) {
  const rows = local.prepare(`SELECT * FROM ${table}`).all() as Record<string, unknown>[];
  if (rows.length === 0) continue;
  const cols = Object.keys(rows[0]);
  const updates = cols.filter((c) => c !== key).map((c) => `${c} = EXCLUDED.${c}`).join(", ");
  // 100 rows per statement keeps each statement small.
  for (let i = 0; i < rows.length; i += 100) {
    const chunk = rows.slice(i, i + 100);
    const values: unknown[] = [];
    const tuples = chunk.map((row) => `(${cols.map((c) => { values.push(row[c]); return `$${values.length}`; }).join(", ")})`);
    await online.query(
      `INSERT INTO ${table} (${cols.join(", ")}) VALUES ${tuples.join(", ")}
       ON CONFLICT (${key}) DO ${updates ? `UPDATE SET ${updates}` : "NOTHING"}`,
      values,
    );
  }
}
await online.query("COMMIT");

// Count both sides.
console.log("table             on Mac   online   match");
let allMatch = true;
for (const [table] of TABLES) {
  const mac = (local.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as any).n as number;
  const web = (await online.query(`SELECT COUNT(*)::int AS n FROM ${table}`)).rows[0].n as number;
  const ok = mac === web;
  allMatch &&= ok;
  console.log(`${table.padEnd(16)} ${String(mac).padStart(7)}  ${String(web).padStart(7)}   ${ok ? "yes" : "NO"}`);
}

// Spot check: the gas incident reads back the same online.
const inc = (await online.query("SELECT started_at, ended_at, alarm_numbers, program_name, seconds_to_program_stop FROM gas_incidents")).rows[0];
if (inc) {
  console.log(`\nOnline gas incident: ${new Date(inc.started_at).toISOString()} to ${new Date(inc.ended_at).toISOString()}, ` +
    `alarms ${inc.alarm_numbers}, program ${inc.program_name} stopped after ${inc.seconds_to_program_stop} s`);
}
console.log(allMatch ? "\nAll counts match. Nothing lost." : "\nSOME COUNTS DO NOT MATCH.");
await online.end();
local.close();
process.exitCode = allMatch ? 0 : 1;
