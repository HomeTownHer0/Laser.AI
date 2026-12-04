// Step 2a: turn the raw signal rows into a list of program runs.
// Run it with:  npm run programs
//
// The rules, in plain words:
//   * A run starts when "program running" (node 35.Running) turns on and no run is open.
//   * It closes when the program "ended" (35.Ended) or was "aborted" (35.Aborted).
//   * If it was stopped first, we note why: by the operator or by a malfunction.
//   * Run time and beam-on are the highest values the machine sent between this
//     run's start and the next run's start. Sheet data is the last sheet loaded.
// Safe to run again: it clears this machine's runs and builds them fresh.
import { openDb } from "./db.ts";

interface Reading {
  reading_id: string;
  machine_id: string;
  node_id: string;
  source_time: string;
  value_number: number | null;
  value_text: string | null;
  value_json: string;
  is_simulated: number;
}

interface Run {
  machine_id: string;
  program_name: string | null;
  started_at: string;
  ended_at: string | null;
  end_state: "Ended" | "Aborted" | "Open";
  stop_reason: "Operator" | "Malfunction" | null;
  is_simulated: number;
}

// Rows in the recording are numbered (#0, #1, ...). Several share the same second,
// so we use that number to keep them in the order the machine sent them.
const fileOrder = (id: string) => Number(id.split("#").pop());

const db = openDb();
const machines = db.prepare("SELECT machine_id FROM machines ORDER BY machine_id").all() as { machine_id: string }[];

const insertRun = db.prepare(`
  INSERT INTO program_runs (run_id, machine_id, program_name, started_at, ended_at, end_state, stop_reason,
                            net_run_seconds, gross_run_seconds, beam_on_seconds,
                            sheet_thickness_mm, sheet_material, sheet_x_mm, sheet_y_mm, is_simulated)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

db.exec("BEGIN");
for (const { machine_id } of machines) {
  const readings = (
    db.prepare("SELECT * FROM signal_readings WHERE machine_id = ? ORDER BY source_time").all(machine_id) as unknown as Reading[]
  ).sort((a, b) => a.source_time.localeCompare(b.source_time) || fileOrder(a.reading_id) - fileOrder(b.reading_id));

  // 1. Find where each run starts and stops.
  const runs: Run[] = [];
  let open: Run | null = null;
  let programName: string | null = null;
  for (const r of readings) {
    const on = r.value_number === 1;
    if (r.node_id === "32" && r.value_text) {
      programName = r.value_text;
      if (open && !open.program_name) open.program_name = programName;
    }
    if (r.node_id === "35.Running" && on && !open) {
      open = { machine_id, program_name: programName, started_at: r.source_time, ended_at: null,
               end_state: "Open", stop_reason: null, is_simulated: r.is_simulated };
      runs.push(open);
    }
    if (!open) continue;
    if (r.node_id === "35.StoppedOperator" && on) open.stop_reason = "Operator";
    if (r.node_id === "35.StoppedMalfunction" && on) open.stop_reason = "Malfunction";
    if ((r.node_id === "35.Ended" || r.node_id === "35.Aborted") && on) {
      open.end_state = r.node_id === "35.Ended" ? "Ended" : "Aborted";
      open.ended_at = r.source_time;
      open = null;
    }
  }

  // 2. Fill in times and sheet: last value sent between this start and the next start.
  db.prepare("DELETE FROM program_runs WHERE machine_id = ?").run(machine_id);
  runs.forEach((run, i) => {
    const windowEnd = runs[i + 1]?.started_at ?? "9999";
    const inWindow = readings.filter((r) => r.source_time >= run.started_at && r.source_time < windowEnd);
    // Counters only count up during a run, so the highest value is the run's total.
    // (We don't use "last value": the machine zeroes beam-on a split second
    // before it reports the next program running, which would wipe the total.)
    const highest = (node: string) => {
      const values = inWindow.filter((r) => r.node_id === node && r.value_number !== null).map((r) => r.value_number as number);
      return values.length ? Math.max(...values) : null;
    };

    const sheetRow = readings.filter((r) => r.node_id === "147" && r.value_json !== "null" && r.source_time <= run.started_at).at(-1);
    const sheet = sheetRow ? JSON.parse(sheetRow.value_json)[0] : null;

    insertRun.run(
      `${machine_id}@${run.started_at}`, machine_id, run.program_name, run.started_at, run.ended_at,
      run.end_state, run.stop_reason,
      highest("43.NetRunTime"),
      highest("43.GrossRunTime"),
      highest("59"),
      sheet?.Thickness ?? null, sheet?.Grade ?? null, sheet?.XLength ?? null, sheet?.YLength ?? null,
      run.is_simulated,
    );
  });
}
db.exec("COMMIT");

// Show the result as a table.
const rows = db.prepare("SELECT * FROM program_runs ORDER BY machine_id, started_at").all() as any[];
const t = (iso: string | null) => (iso ? iso.slice(11, 19) : "--------");
const s = (n: number | null) => (n === null ? "  -" : String(n).padStart(3));
console.log(`${rows.length} program runs (times UTC, seconds)\n`);
console.log("#  start     end       program      result                          run  beam  sheet");
rows.forEach((r, i) => {
  const result = r.end_state + (r.stop_reason ? ` (stopped: ${r.stop_reason})` : "");
  const sheet = r.sheet_thickness_mm ? `${r.sheet_thickness_mm} mm ${r.sheet_material} ${r.sheet_x_mm}x${r.sheet_y_mm}` : "";
  console.log(`${String(i + 1).padEnd(2)} ${t(r.started_at)}  ${t(r.ended_at)}  ${String(r.program_name).padEnd(11)}  ${result.padEnd(30)}  ${s(r.net_run_seconds)}  ${s(r.beam_on_seconds)}  ${sheet}`);
});
const beam = rows.reduce((sum, r) => sum + (r.beam_on_seconds ?? 0), 0);
const run = rows.reduce((sum, r) => sum + (r.net_run_seconds ?? 0), 0);
console.log(`\nTotal: ${run} s run time, ${beam} s beam-on.`);
db.close();
