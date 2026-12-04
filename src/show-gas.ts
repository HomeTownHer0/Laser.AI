// Shows the real gas pressure incident in the recording, straight from the database.
// Run it with:  npm run gas
import { openDb } from "./db.ts";

// Gas-related alarm numbers seen in the recording, with a plain-English label.
const GAS_ALARMS: Record<string, string> = {
  "7190021": "Cutting gas (compressed air) below 5 bar",
  "7090007": "Nitrogen below 27 bar (warning)",
  "7190027": "Machine compressed air too low",
  "7190007": "Nitrogen below 11 bar (error)",
  "80000108": "Gas flushing active (normal)",
};

const db = openDb();
const gasNumbers = Object.keys(GAS_ALARMS);
const marks = gasNumbers.map(() => "?").join(", ");

const gasEvents = db.prepare(`
  SELECT occurred_at, alarm_number, level, is_active, message
  FROM alarm_events
  WHERE alarm_number IN (${marks}) AND alarm_number <> '80000108'
  ORDER BY occurred_at, event_id`).all(...gasNumbers) as any[];

if (gasEvents.length === 0) {
  console.log("No gas pressure alarms found. Did you run `npm run db:load` first?");
  process.exit(1);
}

// Look from 60 seconds before the first gas alarm to the end of the incident.
const windowStart = new Date(new Date(gasEvents[0].occurred_at).getTime() - 60_000).toISOString();
const windowEnd = gasEvents[gasEvents.length - 1].occurred_at;

const programEvents = db.prepare(`
  SELECT r.source_time AS at, r.node_id, r.value_number, r.value_text
  FROM signal_readings r
  WHERE r.source_time BETWEEN ? AND ?
    AND r.node_id IN ('32', '35.Running', '35.StoppedMalfunction', '35.Aborted', '70', '59', '43.NetRunTime')
  ORDER BY r.source_time, r.reading_id`).all(windowStart, windowEnd) as any[];

const LABELS: Record<string, (n: number | null, t: string | null) => string | null> = {
  "32": (_n, t) => (t ? `Program loaded: ${t}` : null),
  "35.Running": (n) => (n === 1 ? "Program RUNNING" : "Program no longer running"),
  "35.StoppedMalfunction": (n) => (n === 1 ? "Program STOPPED by MALFUNCTION" : null),
  "35.Aborted": (n) => (n === 1 ? "Program ABORTED" : null),
  "70": (n) => (n === 1 ? "Feed hold ON (axes stopped)" : null),
  "59": (n) => `Net beam-on time counter: ${n} s`,
  "43.NetRunTime": (n) => `Program net run time: ${n} s`,
};

type Line = { at: string; text: string };
const lines: Line[] = [];
for (const e of gasEvents) {
  const label = GAS_ALARMS[e.alarm_number];
  lines.push({ at: e.occurred_at, text: `${e.is_active ? "GAS ALARM ON " : "gas alarm off"}  ${label}   [${e.level} ${e.alarm_number}: "${e.message}"]` });
}
for (const p of programEvents) {
  const text = LABELS[p.node_id]?.(p.value_number, p.value_text);
  if (text) lines.push({ at: p.at, text: `machine       ${text}` });
}
lines.sort((a, b) => a.at.localeCompare(b.at));

console.log("\nGAS PRESSURE INCIDENT - TruLaser recording, 9 March 2021 (times in UTC)");

// Which sheet was on the machine: the last technology list sent before the first gas alarm.
const sheetRow = db.prepare(`
  SELECT value_json FROM signal_readings
  WHERE node_id = '147' AND source_time <= ? AND value_text IS NULL AND value_json <> 'null'
  ORDER BY source_time DESC LIMIT 1`).get(gasEvents[0].occurred_at) as { value_json: string } | undefined;
const sheet = sheetRow ? JSON.parse(sheetRow.value_json)[0] : null;
if (sheet) {
  console.log(`Sheet on the machine: ${sheet.Thickness} mm, material ${sheet.MaterialGroup} (${sheet.Grade}), ${sheet.SheetDimensionX} x ${sheet.SheetDimensionY} mm`);
}
console.log("");
for (const l of lines) console.log(`${l.at.slice(11, 19)}  ${l.text}`);

const first = gasEvents[0].occurred_at;
const stop = programEvents.find((p) => p.node_id === "35.StoppedMalfunction" && p.value_number === 1)?.at;
if (stop) {
  const secs = (new Date(stop).getTime() - new Date(first).getTime()) / 1000;
  console.log(`\nFirst gas alarm to program stopped by malfunction: ${secs.toFixed(1)} seconds.`);
}
console.log("Note: the recording holds the machine's own threshold alarms, not a live bar reading.\n");
db.close();
