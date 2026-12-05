// Step 6a: the stop finder for the recorded data on this Mac. "Why did my laser stop?" in plain code.
// Run it with:  npm run stops   (after npm run db:load and npm run programs)
// The rules themselves live in src/stop-rules.ts (shared with the live watcher).
// Safe to run again: it clears each machine's stops and builds them fresh.
import { openDb } from "./db.ts";
import { findStops, STOP_SIGNAL_NODES, type AlarmRow, type SignalRow } from "./stop-rules.ts";

const hms = (t: string) => t.slice(11, 19);

const db = openDb();
const machines = db.prepare("SELECT machine_id FROM machines ORDER BY machine_id").all() as { machine_id: string }[];
const insert = db.prepare(`
  INSERT INTO stops (stop_id, machine_id, run_id, program_name, stopped_at, restarted_at, down_seconds, down_until_end,
                     stopped_by, kind, outcome, alarm_count, main_alarm_number, main_alarm_text, alarms, is_simulated)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`);

db.exec("BEGIN");
for (const { machine_id } of machines) {
  const signals = db.prepare(`
    SELECT reading_id AS id, node_id, source_time, value_number, value_text FROM signal_readings
    WHERE machine_id = ? AND reading_id NOT LIKE 'live:%' AND node_id IN (${STOP_SIGNAL_NODES.map(() => "?").join(", ")})`)
    .all(machine_id, ...STOP_SIGNAL_NODES) as unknown as SignalRow[];
  const alarms = db.prepare(`
    SELECT event_id AS id, occurred_at, alarm_identifier, alarm_number, level, message, is_active FROM alarm_events
    WHERE machine_id = ? AND event_id NOT LIKE 'live:%'`).all(machine_id) as unknown as AlarmRow[];
  const runs = db.prepare("SELECT run_id, started_at FROM program_runs WHERE machine_id = ? ORDER BY started_at").all(machine_id) as any[];
  const dataEnd = (db.prepare(`
    SELECT MAX(t) AS t FROM (SELECT source_time AS t FROM signal_readings WHERE machine_id = ?
                             UNION ALL SELECT occurred_at FROM alarm_events WHERE machine_id = ?)`).get(machine_id, machine_id) as any).t as string;

  db.prepare("DELETE FROM stops WHERE machine_id = ?").run(machine_id);
  for (const st of findStops(signals, alarms, dataEnd)) {
    const run = runs.filter((r) => r.started_at <= st.stopped_at).at(-1);
    insert.run(
      `${machine_id}@${st.stopped_at}`, machine_id, run?.run_id ?? null, st.program_name, st.stopped_at, st.restarted_at,
      st.down_seconds, st.down_until_end ? 1 : 0, st.stopped_by, st.kind, st.outcome, st.window_alarms.length,
      st.main_alarm?.alarm_number ?? null, st.main_alarm?.message ?? null,
      st.window_alarms.map((a) => `${hms(a.occurred_at)} ${a.level} ${a.alarm_number}: ${a.message}`).join(" | ") || null,
    );
  }
}
db.exec("COMMIT");

// Show the ledger.
const rows = db.prepare("SELECT * FROM stops ORDER BY machine_id, stopped_at").all() as any[];
let machine = "";
for (const r of rows) {
  if (r.machine_id !== machine) {
    machine = r.machine_id;
    const m = rows.filter((x) => x.machine_id === machine);
    const big = m.filter((x) => x.kind !== "short pause");
    console.log(`\n${machine.toUpperCase()}: ${m.length} stops (${big.length} that matter, ${m.length - big.length} short pauses)`);
    console.log("time      program      kind           down      cause (first error, or warning, in the 30 s before)");
  }
  const down = `${Math.round(r.down_seconds)} s${r.down_until_end ? "+" : ""}`;
  const cause = r.main_alarm_text ? `${r.main_alarm_number}: ${r.main_alarm_text}`.slice(0, 90) : "(no alarm)";
  console.log(`${hms(r.stopped_at)}  ${String(r.program_name).padEnd(11)}  ${r.kind.padEnd(13)}  ${down.padStart(6)}    ${cause}`);
}
db.close();
