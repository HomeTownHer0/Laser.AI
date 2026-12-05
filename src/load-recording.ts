// Step 1: load TRUMPF's real recordings into the local SQLite database, one machine each.
// Run it with:  npm run db:load                      (both machines)
//          or:  npm run db:load -- trulaser          (one machine)
//          or:  npm run db:load -- trulaser-center
// Safe to run again: rows that are already there are skipped.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { openDb, toUtc, DB_PATH } from "./db.ts";
import { SIGNALS, signalInfo } from "./signals.ts";

// The two real recordings that ship with TRUMPF's open-source demo server.
export const RECORDINGS = [
  { machine_id: "trulaser", file: "recordTruLaser.json",
    display_name: "TruLaser (TRUMPF demo recording, 9 Mar 2021)" },
  { machine_id: "trulaser-center", file: "recordTruLaserCenter.json",
    display_name: "TruLaser Center automation cell (TRUMPF demo recording, 9 Mar 2021)" },
];
const RECORDING_DIR = join(import.meta.dirname, "..", "vendor", "OpcUaMachineTools", "MachineDemoServer", "Python");

// The two kinds of entries in a recording file.
interface ValueEntry {
  nodeId: { id: string };
  value: { value: unknown; sourceTimestamp: string };
}
interface AlarmEntry {
  nodeId: { id: string };
  fieldValues: { field: { browseName: { name: string } }; value: unknown }[];
}
type Entry = ValueEntry | AlarmEntry;

if (import.meta.filename === process.argv[1]) {
  const wanted = process.argv[2];
  const toLoad = RECORDINGS.filter((r) => !wanted || r.machine_id === wanted);
  if (toLoad.length === 0) {
    console.log(`Unknown machine: ${wanted}. Use one of: ${RECORDINGS.map((r) => r.machine_id).join(", ")}`);
    process.exit(1);
  }
  const db = openDb();
  for (const rec of toLoad) {
    const { readings, alarms, entries } = loadRecording(db, rec.file, rec.machine_id, rec.display_name);
    console.log(`${rec.machine_id}: read ${entries} entries from ${rec.file}: ${readings} signal values, ${alarms} alarms/messages.`);
  }
  const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  console.log(`Database now holds: ${count("machines")} machines, ${count("signal_readings")} signal values, ${count("alarm_events")} alarms/messages, ${count("signals")} signal names.`);
  console.log(`Known signal names: ${Object.keys(SIGNALS).length}. Database file: ${DB_PATH}`);
  db.close();
}

export function loadRecording(db: ReturnType<typeof openDb>, file: string, machineId: string, displayName: string) {
  const recording: Entry[] = JSON.parse(readFileSync(join(RECORDING_DIR, file), "utf8"));

  const insertMachine = db.prepare(`
    INSERT INTO machines (machine_id, display_name, data_source) VALUES (?, ?, ?)
    ON CONFLICT (machine_id) DO UPDATE SET display_name = excluded.display_name, data_source = excluded.data_source`);
  const insertSignal = db.prepare(
    "INSERT INTO signals (node_id, signal_path, data_type) VALUES (?, ?, ?) ON CONFLICT (node_id) DO NOTHING",
  );
  const insertReading = db.prepare(`
    INSERT INTO signal_readings (reading_id, machine_id, node_id, source_time, value_number, value_text, value_json, is_simulated)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0) ON CONFLICT (reading_id) DO NOTHING`);
  const insertAlarm = db.prepare(`
    INSERT INTO alarm_events (event_id, machine_id, occurred_at, alarm_identifier, alarm_number, level, severity,
                              is_active, message, source_component, raw_json, is_simulated)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0) ON CONFLICT (event_id) DO NOTHING`);

  let readings = 0;
  let alarms = 0;
  db.exec("BEGIN");
  insertMachine.run(machineId, displayName, `replay:${file}`);
  recording.forEach((entry, index) => {
    const rowId = `${file}#${index}`;
    if ("fieldValues" in entry) {
      // An alarm / warning / message from the control.
      const f: Record<string, any> = {};
      for (const fv of entry.fieldValues) f[fv.field.browseName.name] = fv.value;
      const identifier = String(f.AlarmIdentifier ?? "unknown");
      const message = typeof f.Message === "object" && f.Message !== null ? f.Message.text : f.Message;
      insertAlarm.run(
        rowId, machineId, toUtc(f.Time), identifier, identifier.split(".").pop() ?? null,
        String(f.ConditionName ?? "Unknown"), typeof f.Severity === "number" ? f.Severity : null,
        f["ActiveState/Id"] === true ? 1 : 0, message ?? null, f.SourceName ?? null, JSON.stringify(entry),
      );
      alarms++;
    } else {
      // A value change on one signal.
      const nodeId = entry.nodeId.id;
      const info = signalInfo(nodeId);
      insertSignal.run(nodeId, info.path, info.dataType);
      const v = entry.value.value;
      const asNumber = typeof v === "number" ? v : typeof v === "boolean" ? (v ? 1 : 0) : null;
      const asText = typeof v === "string" ? v : null;
      insertReading.run(rowId, machineId, nodeId, toUtc(entry.value.sourceTimestamp), asNumber, asText, JSON.stringify(v ?? null));
      readings++;
    }
  });
  db.exec("COMMIT");
  return { readings, alarms, entries: recording.length };
}
