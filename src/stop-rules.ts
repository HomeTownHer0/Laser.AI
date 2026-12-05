// The stop rules, as one plain function used by both the Mac stop finder (npm run stops)
// and the live watcher (npm run web). Same rules, same answers, for recorded and live data.
//
//   * A stop starts when the program reports "stopped" (node 35.Stopped turns on).
//   * Who stopped it: the operator (35.StoppedOperator) or a malfunction (35.StoppedMalfunction).
//   * If the program carries on (35.Stopped turns off without an abort), it was a pause.
//   * If the program is aborted, the machine is down until a program runs again
//     (35.Running turns on), or until the data ends ("still down").
//   * Likely cause: the first error (else warning) that came on in the 30 s before the stop
//     (or up to 3 s after it) and was still on when the program stopped (1 s slack).
//   * Kind: fault (malfunction), operator stop, or short pause (operator stop under 10 s that carried on).

export const STOP_SIGNAL_NODES = ["35.Stopped", "35.StoppedOperator", "35.StoppedMalfunction", "35.Aborted", "35.Running", "32"];

export interface SignalRow { id: string; node_id: string; source_time: string; value_number: number | null; value_text?: string | null }
export interface AlarmRow { id: string; occurred_at: string; alarm_identifier: string; alarm_number: string; level: string; message: string | null; is_active: number }
export interface FoundStop {
  stopped_at: string;
  restarted_at: string | null;
  down_seconds: number;
  down_until_end: boolean;
  stopped_by: "Operator" | "Malfunction" | "Unknown";
  kind: "fault" | "operator stop" | "short pause";
  outcome: "resumed" | "aborted";
  program_name: string | null;
  window_alarms: AlarmRow[];
  main_alarm: AlarmRow | undefined;
}

// Rows that share a timestamp keep the order the machine sent them: the number at the end of the id.
const orderOf = (id: string) => { const n = Number(id.split(/[#:]/).pop()); return Number.isFinite(n) ? n : 0; };
const byTime = <T>(time: (x: T) => string, id: (x: T) => string) => (a: T, b: T) =>
  time(a).localeCompare(time(b)) || orderOf(id(a)) - orderOf(id(b));
const iso = (ms: number) => new Date(ms).toISOString();

// Time limits in seconds of MACHINE time. When a recording is replayed faster (the demo box plays
// at 10x), pass speed = 10 and the limits shrink to match, so the answers stay the same.
export function findStops(signalsIn: SignalRow[], alarmsIn: AlarmRow[], dataEnd: string, speed = 1): FoundStop[] {
  const CAUSE_WINDOW_S = 30 / speed, AFTER_S = 3 / speed, SLACK_S = 1 / speed, SHORT_PAUSE_S = 10 / speed;
  const signals = [...signalsIn].sort(byTime((s) => s.source_time, (s) => s.id));
  const allAlarms = alarmsIn.filter((a) => a.level === "Error" || a.level === "Warning")
    .sort(byTime((a) => a.occurred_at, (a) => a.id));
  const onAlarms = allAlarms.filter((a) => a.is_active === 1);
  const clearedBefore = (a: AlarmRow, t: string) =>
    allAlarms.some((x) => x.alarm_identifier === a.alarm_identifier && x.is_active === 0 && x.occurred_at >= a.occurred_at && x.occurred_at < t);

  type Open = { at: string; by: FoundStop["stopped_by"]; end: string | null; outcome: FoundStop["outcome"]; program: string | null };
  const stops: Open[] = [];
  let open: Open | null = null;
  let waitingForRestart: Open | null = null;
  let program: string | null = null;
  for (const s of signals) {
    if (s.node_id === "32") { if (s.value_text) program = s.value_text; continue; }
    const on = s.value_number === 1;
    if (s.node_id === "35.Stopped" && on && !open) {
      open = { at: s.source_time, by: "Unknown", end: null, outcome: "resumed", program };
      stops.push(open);
    }
    const target = open ?? (stops.at(-1)?.at === s.source_time ? stops.at(-1)! : null);
    if (target && on && s.node_id === "35.StoppedMalfunction") target.by = "Malfunction";
    if (target && on && s.node_id === "35.StoppedOperator" && target.by === "Unknown") target.by = "Operator";
    if (open && on && s.node_id === "35.Aborted") {
      open.outcome = "aborted";
      waitingForRestart = open;
      open = null;
    } else if (open && !on && s.node_id === "35.Stopped") {
      open.end = s.source_time;
      open = null;
    }
    if (waitingForRestart && on && s.node_id === "35.Running") {
      waitingForRestart.end = s.source_time;
      waitingForRestart = null;
    }
  }

  return stops.map((st) => {
    const end = st.end ?? dataEnd;
    const down = Math.max(0, (Date.parse(end) - Date.parse(st.at)) / 1000) * speed; // reported in machine time
    const t = Date.parse(st.at);
    const windowAlarms = onAlarms.filter((a) => a.occurred_at >= iso(t - CAUSE_WINDOW_S * 1000) && a.occurred_at <= iso(t + AFTER_S * 1000));
    const stillOn = windowAlarms.filter((a) => !clearedBefore(a, iso(t - SLACK_S * 1000)));
    const main = stillOn.find((a) => a.level === "Error") ?? stillOn[0];
    const kind: FoundStop["kind"] = st.by === "Malfunction" ? "fault"
      : st.outcome === "resumed" && st.end !== null && down < SHORT_PAUSE_S * speed ? "short pause" : "operator stop";
    return {
      stopped_at: st.at, restarted_at: st.end, down_seconds: down, down_until_end: st.end === null,
      stopped_by: st.by, kind, outcome: st.outcome, program_name: st.program,
      window_alarms: windowAlarms, main_alarm: main,
    };
  });
}
