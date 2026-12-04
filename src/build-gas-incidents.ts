// Step 2b: group gas pressure alarms into incidents.
// Run it with:  npm run incidents   (run `npm run programs` first)
//
// The rules, in plain words:
//   * An incident starts when a gas alarm comes on and no other gas alarm is on.
//   * It stays open while any gas alarm is on (more can join, e.g. nitrogen after air).
//   * It ends when the last gas alarm goes off.
//   * Then we look up the program that was running when it started, and whether
//     that program was stopped by a malfunction during the incident.
// Safe to run again: it clears this machine's incidents and builds them fresh.
import { openDb } from "./db.ts";
import { GAS_ALARMS } from "./gas-alarms.ts";

interface AlarmRow {
  event_id: string;
  occurred_at: string;
  alarm_identifier: string;
  alarm_number: string;
  level: string;
  is_active: number;
  is_simulated: number;
}

interface Incident {
  started_at: string;
  ended_at: string | null;
  alarms: string[]; // alarm numbers, in the order they first came on
  levels: Set<string>;
  is_simulated: number;
}

const fileOrder = (id: string) => Number(id.split("#").pop());
const seconds = (from: string, to: string) => (new Date(to).getTime() - new Date(from).getTime()) / 1000;

const db = openDb();
const machines = db.prepare("SELECT machine_id FROM machines ORDER BY machine_id").all() as { machine_id: string }[];
const gasNumbers = Object.keys(GAS_ALARMS);

const insertIncident = db.prepare(`
  INSERT INTO gas_incidents (incident_id, machine_id, started_at, ended_at, duration_seconds, gases, alarm_numbers,
                             first_alarm_number, worst_level, run_id, program_name, program_stopped,
                             seconds_to_program_stop, beam_on_seconds_in_run, is_simulated)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

db.exec("BEGIN");
for (const { machine_id } of machines) {
  const alarms = (
    db.prepare(`SELECT * FROM alarm_events WHERE machine_id = ? AND alarm_number IN (${gasNumbers.map(() => "?").join(", ")})`)
      .all(machine_id, ...gasNumbers) as unknown as AlarmRow[]
  ).sort((a, b) => a.occurred_at.localeCompare(b.occurred_at) || fileOrder(a.event_id) - fileOrder(b.event_id));

  // 1. Walk the alarms in order, keeping track of which ones are on right now.
  const incidents: Incident[] = [];
  const activeNow = new Set<string>();
  let open: Incident | null = null;
  for (const a of alarms) {
    if (a.is_active === 1) {
      if (!open) {
        open = { started_at: a.occurred_at, ended_at: null, alarms: [], levels: new Set(), is_simulated: a.is_simulated };
        incidents.push(open);
      }
      activeNow.add(a.alarm_identifier);
      if (!open.alarms.includes(a.alarm_number)) open.alarms.push(a.alarm_number);
      open.levels.add(a.level);
    } else {
      activeNow.delete(a.alarm_identifier);
      if (open && activeNow.size === 0) {
        open.ended_at = a.occurred_at;
        open = null;
      }
    }
  }

  // 2. Link each incident to the program run that was going when it started.
  db.prepare("DELETE FROM gas_incidents WHERE machine_id = ?").run(machine_id);
  for (const inc of incidents) {
    const run = db.prepare(`
      SELECT * FROM program_runs
      WHERE machine_id = ? AND started_at <= ? AND (ended_at IS NULL OR ended_at >= ?)
      ORDER BY started_at DESC LIMIT 1`).get(machine_id, inc.started_at, inc.started_at) as any;

    // When did that program get stopped by a malfunction (if it did, during the incident)?
    const stop = run
      ? (db.prepare(`
          SELECT source_time FROM signal_readings
          WHERE machine_id = ? AND node_id = '35.StoppedMalfunction' AND value_number = 1
            AND source_time >= ? AND (? IS NULL OR source_time <= ?)
          ORDER BY source_time LIMIT 1`).get(machine_id, inc.started_at, inc.ended_at, inc.ended_at) as any)
      : undefined;

    const gases = [...new Set(inc.alarms.map((n) => GAS_ALARMS[n].gas))].join(", ");
    insertIncident.run(
      `${machine_id}@${inc.started_at}`, machine_id, inc.started_at, inc.ended_at,
      inc.ended_at ? seconds(inc.started_at, inc.ended_at) : null,
      gases, inc.alarms.join(", "), inc.alarms[0],
      inc.levels.has("Error") ? "Error" : "Warning",
      run?.run_id ?? null, run?.program_name ?? null,
      stop ? 1 : 0,
      stop ? seconds(inc.started_at, stop.source_time) : null,
      run?.beam_on_seconds ?? null,
      inc.is_simulated,
    );
  }
}
db.exec("COMMIT");

// Show the result.
const rows = db.prepare("SELECT * FROM gas_incidents ORDER BY machine_id, started_at").all() as any[];
const t = (iso: string | null) => (iso ? iso.slice(11, 19) : "still on");
console.log(`${rows.length} gas incident(s) (times UTC)\n`);
for (const r of rows) {
  console.log(`Incident ${t(r.started_at)} to ${t(r.ended_at)}  (${r.duration_seconds ?? "?"} s)`);
  console.log(`  Gases:        ${r.gases}`);
  console.log(`  Alarms:       ${r.alarm_numbers.split(", ").map((n: string) => `${n} ${GAS_ALARMS[n].label}`).join("\n                ")}`);
  console.log(`  Worst level:  ${r.worst_level}`);
  console.log(`  Program:      ${r.program_name ?? "none running"}`);
  if (r.program_stopped) {
    console.log(`  Effect:       program STOPPED by malfunction ${r.seconds_to_program_stop} s after the first gas alarm`);
  } else {
    console.log(`  Effect:       program not stopped by it`);
  }
  console.log(`  Beam-on in that run: ${r.beam_on_seconds_in_run ?? "-"} s\n`);
}
db.close();
