// Turns raw machine rows into short plain-English feed lines for the live page.
// Our own wording. Alarm numbers stay in the database; the page shows words.
import { PLAIN_CAUSES } from "./plain-causes.ts";

export type Tone = "run" | "info" | "warn" | "fault" | "clear";
export interface FeedLine { text: string; tone: Tone }

// Machine messages that arrive in German, in plain English.
const GERMAN: Record<string, string> = {
  "Lichtschranke 1 unterbrochen": "Light barrier 1 interrupted",
  "Verbindung zur Steuerung unterbrochen": "Connection to the control interrupted",
  "Steuerung wurde eingeschaltet": "Control switched on",
};

export function plainAlarmText(alarmNumber: string, message: string | null): string {
  const device = /participant (\d+) has failed/i.exec(message ?? "");
  if (device) return `Fieldbus device ${device[1]} not responding`;
  if (PLAIN_CAUSES[alarmNumber]) return PLAIN_CAUSES[alarmNumber].text;
  const m = (message ?? "").trim();
  let english = (GERMAN[m] ?? m).replace(/,?\s*\(?cause \d+.*$/i, "").replace(/!$/, "").trim();
  // Manual-style messages: keep the first sentence only.
  if (english.length > 70) english = english.split(/(?<=[.])\s/)[0].replace(/\.$/, "");
  return english || "Machine message";
}

export function describeAlarm(a: { alarm_number: string; level: string; is_active: number; message: string | null }): FeedLine | null {
  const text = plainAlarmText(a.alarm_number, a.message);
  if (a.level === "Error" || a.level === "Warning") {
    if (a.is_active !== 1) return { text: `Cleared: ${text}`, tone: "clear" };
    return { text, tone: a.level === "Error" ? "fault" : "warn" };
  }
  // Notifications are mostly chatter; keep only the few that tell the story.
  if (/production plan/i.test(a.message ?? "") || /switched on|eingeschaltet/i.test(a.message ?? "")) {
    return { text, tone: "info" };
  }
  return null;
}

// Friendly program names for the screen, instead of NC program codes.
const PROGRAM_NAMES: Record<string, string> = {
  O_ABSTAND: "Program 1", OHNE_ABST: "Program 2", O_ABSTAND2: "Program 3", // TruLaser
  OPCUA_01_1: "Program 1", OPCUA_02_1: "Program 2",                      // TruLaser Center
};
const seenPrograms = new Map<string, string>();
export function friendlyProgram(code: string | null | undefined): string | null {
  if (!code) return null;
  if (PROGRAM_NAMES[code]) return PROGRAM_NAMES[code];
  if (!seenPrograms.has(code)) seenPrograms.set(code, `Program ${String.fromCharCode(65 + seenPrograms.size)}`); // Program A, B, …
  return seenPrograms.get(code)!;
}

export const FEED_NODES = ["32", "35.Running", "35.StoppedOperator", "35.StoppedMalfunction", "35.Aborted", "35.Ended", "70", "59", "147"];

export function describeReading(r: { node_id: string; value_number: number | null; value_text: string | null; value_json: string }): FeedLine | null {
  const on = r.value_number === 1;
  switch (r.node_id) {
    case "32": return r.value_text ? { text: `Program loaded: ${friendlyProgram(r.value_text)}`, tone: "info" } : null;
    case "35.Running": return on ? { text: "Program running", tone: "run" } : null;
    case "35.StoppedOperator": return on ? { text: "Stopped by operator", tone: "warn" } : null;
    case "35.StoppedMalfunction": return on ? { text: "Stopped by a malfunction", tone: "fault" } : null;
    case "35.Aborted": return on ? { text: "Program aborted", tone: "fault" } : null;
    case "35.Ended": return on ? { text: "Program finished", tone: "run" } : null;
    case "70": return on ? { text: "Feed hold: axes stopped", tone: "warn" } : null;
    case "59": return r.value_number ? { text: `Beam-on time this program: ${r.value_number} s`, tone: "info" } : null;
    case "147": {
      try {
        const raw = JSON.parse(r.value_json)?.[0];
        if (!raw) return null;
        // Recorded rows use "Thickness", live rows (via the OPC UA library) use "thickness".
        const s = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k.toLowerCase(), v])) as any;
        const material = s.materialgroup ?? s.grade ?? "";
        return { text: `Sheet loaded: ${s.thickness} mm ${material}, ${s.xlength} × ${s.ylength} mm`.replace(/\s+,/, ","), tone: "info" };
      } catch { return null; }
    }
    default: return null;
  }
}
