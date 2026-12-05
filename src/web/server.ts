// The demo dashboard, served on this Mac only (localhost).
// Run it with:  npm run web   then open http://localhost:4321
//
// The page never talks to the database itself. It asks this little server for
// /api/machines, and the server reads the ONLINE logbook (Supabase) with the
// password from .env. So the password never reaches the browser.
// Read-only: this server only runs SELECT queries.
//
// For the demo it shows the 2021 recordings only (rows loaded from the recording files),
// not the "live:" rows the Docker box adds.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { supabasePool } from "../supabase.ts";
import { plainCause } from "../plain-causes.ts";

const PORT = 4321;
const PAGE = join(import.meta.dirname, "..", "..", "web", "index.html");
const pool = supabasePool();
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v);

async function rows(sql: string, params: unknown[] = []) {
  const r = await pool.query(sql, params);
  return r.rows.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, iso(v)])));
}

const SHORT_NAMES: Record<string, string> = { trulaser: "TruLaser", "trulaser-center": "TruLaser Center" };
const ROLES: Record<string, string> = { trulaser: "Laser cutting machine", "trulaser-center": "Laser with automation cell" };

async function machinesSnapshot() {
  const machines = await rows("SELECT machine_id, display_name FROM machines ORDER BY machine_id");
  const out = [];
  for (const m of machines) {
    const id = m.machine_id as string;
    const [span] = await rows(`
      SELECT MIN(t) AS first, MAX(t) AS last FROM (
        SELECT source_time AS t FROM signal_readings WHERE machine_id = $1 AND reading_id NOT LIKE 'live:%'
        UNION ALL SELECT occurred_at FROM alarm_events WHERE machine_id = $1 AND event_id NOT LIKE 'live:%') x`, [id]);
    if (!span?.first) continue;
    const runs = await rows(`
      SELECT program_name, started_at, ended_at, end_state, stop_reason, net_run_seconds, beam_on_seconds
      FROM program_runs WHERE machine_id = $1 AND started_at BETWEEN $2 AND $3 ORDER BY started_at`, [id, span.first, span.last]);
    const stops = await rows(`
      SELECT program_name, stopped_at, restarted_at, down_seconds, down_until_end, stopped_by, kind, main_alarm_number, main_alarm_text
      FROM stops WHERE machine_id = $1 AND kind <> 'short pause' AND stopped_at BETWEEN $2 AND $3 ORDER BY stopped_at`, [id, span.first, span.last]);
    out.push({
      machine_id: id,
      name: SHORT_NAMES[id] ?? id,
      role: ROLES[id] ?? "",
      span,
      runs,
      stops: stops.map((s) => ({ ...s, cause: plainCause(s.main_alarm_number as string, s.main_alarm_text as string) })),
    });
  }
  return { source: "Supabase (online logbook)", recording: "Real TRUMPF recordings, 9 March 2021", machines: out };
}

createServer(async (req, res) => {
  try {
    if (req.url === "/" || req.url === "/index.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(readFileSync(PAGE)); // read each time, so page edits show on refresh
    } else if (req.url === "/api/machines") {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(await machinesSnapshot()));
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
