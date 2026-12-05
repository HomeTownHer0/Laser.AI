// Step 5a: the dashboard, served on this Mac only (localhost).
// Run it with:  npm run web   then open http://localhost:4321
//
// The page never talks to the database itself. It asks this little server for
// /api/snapshot, and the server reads the ONLINE logbook (Supabase) with the
// password from .env. So the password never reaches the browser.
// Read-only: this server only runs SELECT queries.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { supabasePool } from "../supabase.ts";
import { GAS_ALARMS } from "../gas-alarms.ts";
import { GAS_NOTES, gasPartStatus, machineHoursPerDay } from "../gas-status.ts";

const PORT = 4321;
const PAGE = join(import.meta.dirname, "..", "..", "web", "index.html");
const pool = supabasePool();
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v);

// Postgres gives dates back as Date objects; turn them into the same UTC text we use everywhere.
async function rows(sql: string, params: unknown[] = []) {
  const r = await pool.query(sql, params);
  return r.rows.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, iso(v)])));
}

async function snapshot() {
  const [machine] = await rows("SELECT * FROM machines ORDER BY machine_id LIMIT 1");
  const id = machine.machine_id;
  const [span] = await rows(`
    SELECT MIN(t) AS first, MAX(t) AS last FROM (
      SELECT source_time AS t FROM signal_readings WHERE machine_id = $1
      UNION ALL SELECT occurred_at FROM alarm_events WHERE machine_id = $1) x`, [id]);
  const programs = await rows("SELECT * FROM program_runs WHERE machine_id = $1 ORDER BY started_at", [id]);
  const incidents = await rows("SELECT * FROM gas_incidents WHERE machine_id = $1 ORDER BY started_at", [id]);
  const gasAlarms = await rows(`
    SELECT event_id, occurred_at, alarm_number, level, is_active, message FROM alarm_events
    WHERE machine_id = $1 AND alarm_number = ANY($2) ORDER BY occurred_at, event_id`, [id, Object.keys(GAS_ALARMS)]);
  const programSignals = await rows(`
    SELECT source_time, node_id, value_number, value_text FROM signal_readings
    WHERE machine_id = $1 AND node_id IN ('32', '35.Running', '35.StoppedMalfunction', '35.StoppedOperator', '35.Aborted', '35.Ended', '70', '59', '43.NetRunTime')
    ORDER BY source_time`, [id]);
  const partRows = await rows(`
    SELECT p.*, s.on_hand, s.counted_at, sup.name AS supplier_name, sup.is_approved, sup.payment_terms
    FROM parts p JOIN stock s ON s.part_id = p.part_id JOIN suppliers sup ON sup.supplier_id = p.supplier_id
    WHERE p.category = 'gas' ORDER BY p.part_id`);
  const orders = await rows("SELECT * FROM orders ORDER BY proposed_at DESC");
  const settings = Object.fromEntries((await rows("SELECT setting_key, setting_value FROM settings")).map((s) => [s.setting_key, s.setting_value]));

  // Same plain-code math as `npm run gas-status`.
  const dataSeconds = (Date.parse(span.last as string) - Date.parse(span.first as string)) / 1000;
  const beamOn = programs.reduce((sum, p) => sum + Number(p.beam_on_seconds ?? 0), 0);
  const hoursPerDay = machineHoursPerDay();
  const beamHoursPerDay = Math.round((beamOn / dataSeconds) * hoursPerDay * 100) / 100;
  const parts = partRows.map((p) => ({
    ...gasPartStatus(p, (beamOn / dataSeconds) * hoursPerDay), supplier_name: p.supplier_name, payment_terms: p.payment_terms,
  }));

  return {
    source: "Supabase (online logbook)",
    machine, span, programs, incidents, programSignals, orders, settings,
    gasAlarms: gasAlarms.map((a) => ({ ...a, ...GAS_ALARMS[a.alarm_number as string] })),
    gasStatus: { data_seconds: dataSeconds, beam_on_seconds: beamOn, machine_hours_per_day: hoursPerDay, beam_on_hours_per_day: beamHoursPerDay, parts },
    notes: GAS_NOTES,
  };
}

createServer(async (req, res) => {
  try {
    if (req.url === "/" || req.url === "/index.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(readFileSync(PAGE)); // read each time, so page edits show on refresh
    } else if (req.url === "/api/snapshot") {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(await snapshot()));
    } else {
      res.writeHead(404).end("Not found");
    }
  } catch (e) {
    console.error(e);
    res.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ error: (e as Error).message }));
  }
}).listen(PORT, "127.0.0.1", () => {
  console.log(`Dashboard running on this Mac only: http://localhost:${PORT}   (Ctrl + C to stop)`);
});
