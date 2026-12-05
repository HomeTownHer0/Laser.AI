// Step 6a: the stop finder. "Why did my laser stop?" in plain code, for every machine.
// Run it with:  npm run stops   (after npm run db:load and npm run programs)
//
// The rules, in plain words:
//   * A stop starts when the program reports "stopped" (node 35.Stopped turns on).
//   * Who stopped it: the operator (35.StoppedOperator) or a malfunction (35.StoppedMalfunction).
//   * If the program carries on (35.Stopped turns off without an abort), it was a pause: it ends there.
//   * If the program is aborted, the machine is down until a program runs again
//     (35.Running turns on), or until the recording ends ("or more").
//   * The likely cause: the first error (else warning) that came on in the 30 seconds before the
//     stop (or up to 3 seconds after it) and was still on when the program stopped.
//   * Kind: fault (malfunction), operator stop, or short pause (operator stop under 10 s that carried on).
// Safe to run again: it clears each machine's stops and builds them fresh.
import { openDb } from "./db.ts";

const CAUSE_WINDOW_S = 30;
const AFTER_S = 3; // the alarm that explains a stop often arrives a second or two after it
const SHORT_PAUSE_S = 10;

const fileOrder = (id: string) => Number(id.split("#").pop());
const sec = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 1000;
const hms = (t: string) => t.slice(11, 19);

const db = openDb();
const machines = db.prepare("SELECT machine_id FROM machines ORDER BY machine_id").all() as { machine_id: string }[];
const insert = db.prepare(`
  INSERT INTO stops (stop_id, machine_id, run_id, program_name, stopped_at, restarted_at, down_seconds, down_until_end,
                     stopped_by, kind, outcome, alarm_count, main_alarm_number, main_alarm_text, alarms, is_simulated)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

db.exec("BEGIN");
for (const { machine_id } of machines) {
  const signals = (db.prepare(`
    SELECT reading_id, node_id, source_time, value_number, is_simulated FROM signal_readings
    WHERE machine_id = ? AND node_id IN ('35.Stopped', '35.StoppedOperator', '35.StoppedMalfunction', '35.Aborted', '35.Running')`)
    .all(machine_id) as any[])
    .sort((a, b) => a.source_time.localeCompare(b.source_time) || fileOrder(a.reading_id) - fileOrder(b.reading_id));
  const allAlarms = (db.prepare(`
    SELECT event_id, occurred_at, alarm_identifier, alarm_number, level, message, is_active FROM alarm_events
    WHERE machine_id = ? AND level IN ('Error', 'Warning')`).all(machine_id) as any[])
    .sort((a, b) => a.occurred_at.localeCompare(b.occurred_at) || fileOrder(a.event_id) - fileOrder(b.event_id));
  const alarms = allAlarms.filter((a) => a.is_active === 1);
  // Was this alarm switched off again before the given time? (Then it did not cause the stop.)
  const clearedBefore = (a: any, t: string) =>
    allAlarms.some((x) => x.alarm_identifier === a.alarm_identifier && x.is_active === 0 && x.occurred_at >= a.occurred_at && x.occurred_at < t);
  const runs = db.prepare("SELECT run_id, program_name, started_at, ended_at FROM program_runs WHERE machine_id = ? ORDER BY started_at").all(machine_id) as any[];
  const dataEnd = (db.prepare(`
    SELECT MAX(t) AS t FROM (SELECT source_time AS t FROM signal_readings WHERE machine_id = ?
                             UNION ALL SELECT occurred_at FROM alarm_events WHERE machine_id = ?)`).get(machine_id, machine_id) as any).t as string;

  // 1. Walk the program status signals in the order the machine sent them.
  type Stop = { at: string; by: string; end: string | null; outcome: "resumed" | "aborted"; sim: number };
  const stops: Stop[] = [];
  let open: Stop | null = null;
  let waitingForRestart: Stop | null = null;
  for (const s of signals) {
    const on = s.value_number === 1;
    if (s.node_id === "35.Stopped" && on && !open) {
      open = { at: s.source_time, by: "Unknown", end: null, outcome: "resumed", sim: s.is_simulated };
      stops.push(open);
    }
    // The reason flag can arrive just after "stopped", in the same second.
    const target = open ?? (stops.at(-1)?.at === s.source_time ? stops.at(-1) : null);
    if (target && on && s.node_id === "35.StoppedMalfunction") target.by = "Malfunction";
    if (target && on && s.node_id === "35.StoppedOperator" && target.by === "Unknown") target.by = "Operator";
    if (open && on && s.node_id === "35.Aborted") {
      open.outcome = "aborted";
      waitingForRestart = open;
      open = null;
    } else if (open && !on && s.node_id === "35.Stopped") {
      open.end = s.source_time; // carried on: the pause is over
      open = null;
    }
    if (waitingForRestart && on && s.node_id === "35.Running") {
      waitingForRestart.end = s.source_time;
      waitingForRestart = null;
    }
  }

  // 2. Write each stop with its likely cause and lost time.
  db.prepare("DELETE FROM stops WHERE machine_id = ?").run(machine_id);
  for (const st of stops) {
    const end = st.end ?? dataEnd;
    const down = sec(st.at, end);
    const windowStart = new Date(Date.parse(st.at) - CAUSE_WINDOW_S * 1000).toISOString();
    const windowEnd = new Date(Date.parse(st.at) + AFTER_S * 1000).toISOString();
    const before = alarms.filter((a) => a.occurred_at >= windowStart && a.occurred_at <= windowEnd);
    // Likely cause: the first error (else warning) that was still on when the program stopped.
    // (1 s of slack: a button press like FEED HOLD can come on and off in the same second as the stop.)
    const oneSecondBefore = new Date(Date.parse(st.at) - 1000).toISOString();
    const stillOn = before.filter((a) => !clearedBefore(a, oneSecondBefore));
    const main = stillOn.find((a) => a.level === "Error") ?? stillOn[0];
    const kind = st.by === "Malfunction" ? "fault"
      : st.outcome === "resumed" && down < SHORT_PAUSE_S ? "short pause" : "operator stop";
    const run = runs.filter((r) => r.started_at <= st.at).at(-1);
    insert.run(
      `${machine_id}@${st.at}`, machine_id, run?.run_id ?? null, run?.program_name ?? null, st.at, st.end, down,
      st.end ? 0 : 1, st.by, kind, st.outcome, before.length, main?.alarm_number ?? null, main?.message ?? null,
      before.map((a) => `${hms(a.occurred_at)} ${a.level} ${a.alarm_number}: ${a.message}`).join(" | ") || null,
      st.sim,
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
