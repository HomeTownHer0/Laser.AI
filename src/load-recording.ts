// Step 1: load TRUMPF's real TruLaser recording into the local SQLite database.
// Run it with:  npm run db:load
// Safe to run again: rows that are already there are skipped.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { openDb, toUtc, DB_PATH } from "./db.ts";
import { SIGNALS, signalInfo } from "./signals.ts";

const RECORDING_FILE = "recordTruLaser.json";
const MACHINE_ID = "trulaser-demo-l99";

// The two kinds of entries in the recording file.
interface ValueEntry {
  nodeId: { id: string };
  value: { value: unknown; sourceTimestamp: string };
}
interface AlarmEntry {
  nodeId: { id: string };
  fieldValues: { field: { browseName: { name: string } }; value: unknown }[];
}
type Entry = ValueEntry | AlarmEntry;

const recording: Entry[] = JSON.parse(
  // TRUMPF's recording, read straight from their demo server folder (kept unchanged).
  readFileSync(
    join(import.meta.dirname, "..", "vendor", "OpcUaMachineTools", "MachineDemoServer", "Python", RECORDING_FILE),
    "utf8",
  ),
);

const db = openDb();
const insertMachine = db.prepare(
  "INSERT INTO machines (machine_id, display_name, data_source) VALUES (?, ?, ?) ON CONFLICT (machine_id) DO NOTHING",
);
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
insertMachine.run(MACHINE_ID, "TruLaser (L99) - TRUMPF demo recording, 9 Mar 2021", `replay:${RECORDING_FILE}`);

recording.forEach((entry, index) => {
  const rowId = `${RECORDING_FILE}#${index}`;

  if ("fieldValues" in entry) {
    // An alarm / warning / message from the control.
    const f: Record<string, any> = {};
    for (const fv of entry.fieldValues) f[fv.field.browseName.name] = fv.value;
    const identifier = String(f.AlarmIdentifier ?? "unknown");
    const message = typeof f.Message === "object" && f.Message !== null ? f.Message.text : f.Message;
    insertAlarm.run(
      rowId,
      MACHINE_ID,
      toUtc(f.Time),
      identifier,
      identifier.split(".").pop() ?? null,
      String(f.ConditionName ?? "Unknown"),
      typeof f.Severity === "number" ? f.Severity : null,
      f["ActiveState/Id"] === true ? 1 : 0,
      message ?? null,
      f.SourceName ?? null,
      JSON.stringify(entry),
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
    insertReading.run(rowId, MACHINE_ID, nodeId, toUtc(entry.value.sourceTimestamp), asNumber, asText, JSON.stringify(v ?? null));
    readings++;
  }
});
db.exec("COMMIT");

const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
console.log(`Read ${recording.length} entries from ${RECORDING_FILE}: ${readings} signal values, ${alarms} alarms/messages.`);
console.log(`Database now holds: ${count("signal_readings")} signal values, ${count("alarm_events")} alarms/messages, ${count("signals")} signals.`);
console.log(`Known signal names: ${Object.keys(SIGNALS).length}. Database file: ${DB_PATH}`);
db.close();
