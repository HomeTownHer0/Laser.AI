// "Approve this report": a presenter can lock in one good AI report per machine fault, so every demo
// run shows the same, reviewed wording. The live AI is still one click away ("Use live AI instead").
// Kept on this Mac in data/approved-reports.json (not secret, but local; not in git).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const FILE = join(import.meta.dirname, "..", "..", "data", "approved-reports.json");

export interface Approved {
  headline: string; what_happened: string; likely_cause: string; where_to_look: string; checks: string[];
  case_reasoning: string; case_conclusion: string;
  timeline: { offsetMs: number; event: string }[]; // time relative to the stop (machine time)
  keyTexts: string[];                              // the key facts, by their plain wording
  approvedAt: string;
}

function readAll(): Record<string, Approved> {
  try { return existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {}; } catch { return {}; }
}
const keyOf = (machineId: string, alarm: string | null) => `${machineId}|${alarm ?? ""}`;

export function getApproved(machineId: string, alarm: string | null): Approved | null {
  return readAll()[keyOf(machineId, alarm)] ?? null;
}
export function setApproved(machineId: string, alarm: string | null, a: Approved | null) {
  const all = readAll();
  if (a) all[keyOf(machineId, alarm)] = a; else delete all[keyOf(machineId, alarm)];
  writeFileSync(FILE, JSON.stringify(all, null, 2));
}

// "hh:mm:ss.ss" (machine clock) -> ms since midnight
export function clockMs(c: string): number | null {
  const m = /^(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?/.exec(String(c).trim());
  if (!m) return null;
  return ((+m[1] * 60 + +m[2]) * 60 + +m[3]) * 1000 + (m[4] ? Math.round(+`0.${m[4]}` * 1000) : 0);
}
export function msClock(ms: number): string {
  const day = 86_400_000, t = ((ms % day) + day) % day;
  const p = (n: number, w = 2) => String(Math.floor(n)).padStart(w, "0");
  return `${p(t / 3_600_000)}:${p((t / 60_000) % 60)}:${p((t / 1000) % 60)}.${p((t % 1000) / 10)}`;
}

// Turn a finished investigation into an approved report (times relative to the stop, facts by wording).
export function toApproved(inv: any, stopClock: string): Approved {
  const stop = clockMs(stopClock) ?? 0;
  const items: { text: string }[] = Array.isArray(inv.events_used) ? inv.events_used : [];
  const keys = (Array.isArray(inv.key_events) ? inv.key_events : []).map((k: any) => items[k.line - 1]?.text).filter(Boolean);
  return {
    headline: inv.headline, what_happened: inv.what_happened, likely_cause: inv.likely_cause, where_to_look: inv.where_to_look ?? "",
    checks: Array.isArray(inv.checks) ? inv.checks : [], case_reasoning: inv.case_reasoning ?? "", case_conclusion: inv.case_conclusion ?? "",
    timeline: (Array.isArray(inv.timeline) ? inv.timeline : []).map((t: any) => ({ offsetMs: (clockMs(t.time) ?? stop) - stop, event: t.event })),
    keyTexts: keys, approvedAt: new Date().toISOString(),
  };
}

// Rebuild the report for this run: same wording, times and fact lines matched to this run's events.
export function fromApproved(a: Approved, stopClock: string, items: { text: string }[]) {
  const stop = clockMs(stopClock) ?? 0;
  const used = new Set<number>();
  const key_events = a.keyTexts.map((text) => {
    const i = items.findIndex((it, n) => it.text === text && !used.has(n));
    if (i >= 0) used.add(i);
    return { line: i + 1 };
  }).filter((k) => k.line > 0);
  return {
    headline: a.headline, what_happened: a.what_happened, likely_cause: a.likely_cause, where_to_look: a.where_to_look, checks: a.checks,
    case_reasoning: a.case_reasoning, case_conclusion: a.case_conclusion, key_events,
    timeline: a.timeline.map((t) => ({ time: msClock(stop + t.offsetMs), event: t.event })),
  };
}
