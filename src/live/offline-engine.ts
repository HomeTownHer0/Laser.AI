// Offline backup: the same demo with no internet and no Docker.
// It replays the two machine recordings from the copy on this Mac (data/laser.db) at the same speed,
// runs the same stop rules, and asks the AI as usual. If the AI cannot be reached, it shows the last
// good AI answer saved on this Mac for that fault (data/ai-cache.json), clearly marked as saved.
// Same events to the page as the live engine, so the page works unchanged.
import { openDbReadOnly } from "../db.ts";
import { findStops, STOP_SIGNAL_NODES, type AlarmRow, type SignalRow } from "../stop-rules.ts";
import { describeAlarm, describeReading, FEED_NODES, friendlyProgram, plainAlarmText } from "../plain-events.ts";
import { plainCause } from "../plain-causes.ts";
import { investigate, localClock } from "./investigate.ts";
import { fromApproved, getApproved } from "./approved.ts";
import { loadFromCache, MACHINE_NAMES, ROLES, saveToCache, type FeedItem } from "./engine.ts";

const SPEED = Number(process.env.LIVE_REPLAY_SPEED ?? 25);
type Listener = (event: string, data: unknown) => void;
interface Row { kind: "reading" | "alarm"; machine_id: string; offset: number; raw: any }

export class OfflineEngine {
  private listeners = new Set<Listener>();
  private machines: string[] = [];
  private rows: Row[] = [];
  private t0 = 0;
  private next = 0;
  private timer: NodeJS.Timeout | null = null;
  private feed: FeedItem[] = [];
  private signals = new Map<string, SignalRow[]>();
  private alarms = new Map<string, AlarmRow[]>();
  private stopsState: any[] = [];
  private investigations: any[] = [];
  private running = new Set<string>();
  private demo: { state: string; startedAt: string | null; message: string } = { state: "ready", startedAt: null, message: "Offline backup: playing from this computer." };

  async start() {
    const db = openDbReadOnly();
    this.machines = (db.prepare("SELECT machine_id FROM machines ORDER BY machine_id").all() as any[]).map((r) => r.machine_id);
    for (const m of this.machines) {
      const readings = db.prepare(`SELECT reading_id AS id, node_id, source_time AS t, value_number, value_text, value_json FROM signal_readings
        WHERE machine_id = ? AND reading_id NOT LIKE 'live:%' AND node_id IN (${[...new Set([...FEED_NODES, ...STOP_SIGNAL_NODES])].map((n) => `'${n}'`).join(",")})`).all(m) as any[];
      const alarms = db.prepare(`SELECT event_id AS id, occurred_at AS t, alarm_identifier, alarm_number, level, is_active, message FROM alarm_events
        WHERE machine_id = ? AND event_id NOT LIKE 'live:%'`).all(m) as any[];
      const all = [...readings.map((r) => ({ kind: "reading" as const, r })), ...alarms.map((r) => ({ kind: "alarm" as const, r }))];
      const first = Math.min(...all.map((x) => Date.parse(x.r.t)));
      for (const x of all) this.rows.push({ kind: x.kind, machine_id: m, offset: (Date.parse(x.r.t) - first) / 1000 / SPEED, raw: x.r });
    }
    db.close();
    const order = (id: string) => Number(String(id).split("#").pop()) || 0;
    this.rows.sort((a, b) => a.offset - b.offset || order(a.raw.id) - order(b.raw.id));
  }

  subscribe(fn: Listener) { this.listeners.add(fn); fn("hello", this.snapshot()); return () => this.listeners.delete(fn); }
  private emit(e: string, d: unknown) { for (const l of this.listeners) l(e, d); }
  snapshot() {
    return {
      machines: this.machines.map((id) => ({ machine_id: id, name: MACHINE_NAMES[id] ?? id, role: ROLES[id] ?? "" })),
      feed: this.feed.slice(-1200), stops: this.stopsState, investigations: this.investigations, pipeline: this.pipeline(),
      analyzer: "offline", demo: this.demo, offline: true, speed: SPEED, runStart: this.t0 ? new Date(this.t0).toISOString() : null,
    };
  }
  private pipeline() {
    const per: Record<string, { events: number; last: string | null }> = {};
    for (const m of this.machines) {
      const mine = this.feed.filter((f) => f.machine_id === m);
      per[m] = { events: (this.signals.get(m)?.length ?? 0) + (this.alarms.get(m)?.length ?? 0), last: mine.at(-1)?.t ?? null };
    }
    return { per_machine: per, now: new Date().toISOString(), offline: true };
  }
  private setDemo(state: string, message = "") { this.demo = { state, startedAt: this.t0 ? new Date(this.t0).toISOString() : null, message }; this.emit("demo", { ...this.demo, runStart: this.demo.startedAt, speed: SPEED }); }

  async startDemo() {
    if (this.demo.state === "running") return this.demo;
    this.clear();
    this.t0 = Date.now();
    this.setDemo("running", "Offline backup: playing from this computer.");
    this.timer = setInterval(() => this.tick(), 250);
    return this.demo;
  }
  async resetDemo() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.clear();
    this.setDemo("ready", "Offline backup: playing from this computer.");
    return this.demo;
  }
  private clear() {
    this.next = 0; this.feed = []; this.stopsState = []; this.investigations = []; this.running.clear();
    for (const m of this.machines) { this.signals.set(m, []); this.alarms.set(m, []); }
    this.emit("hello", this.snapshot());
  }

  private tick() {
    const elapsed = (Date.now() - this.t0) / 1000;
    const fresh: FeedItem[] = [];
    while (this.next < this.rows.length && this.rows[this.next].offset <= elapsed) {
      const row = this.rows[this.next++];
      const t = new Date(this.t0 + row.offset * 1000).toISOString();
      const id = `offline:${row.raw.id}`;
      if (row.kind === "reading") {
        if (STOP_SIGNAL_NODES.includes(row.raw.node_id)) this.signals.get(row.machine_id)!.push({ id, node_id: row.raw.node_id, source_time: t, value_number: row.raw.value_number, value_text: row.raw.value_text });
        const line = describeReading(row.raw);
        if (line) fresh.push({ ...line, id, machine_id: row.machine_id, t });
      } else {
        this.alarms.get(row.machine_id)!.push({ ...row.raw, id, occurred_at: t });
        const line = describeAlarm(row.raw);
        if (line) fresh.push({ ...line, id, machine_id: row.machine_id, t });
      }
    }
    if (fresh.length) { this.feed.push(...fresh); this.emit("feed", fresh); }
    if (Math.round(elapsed * 4) % 4 === 0) { this.updateStops(); this.emit("pipeline", this.pipeline()); }
    // Keep going after the last recorded event: the stops still need their reports. updateStops() ends the run
    // once both are in. Safety net: never longer than 5 minutes.
    if (elapsed > 300 && this.timer) { clearInterval(this.timer); this.timer = null; this.setDemo("finished", "Stopped after 5 minutes."); }
  }

  private updateStops() {
    const now = Date.now();
    const all: any[] = [];
    for (const m of this.machines) {
      for (const st of findStops(this.signals.get(m)!, this.alarms.get(m)!, new Date(now).toISOString(), SPEED)) {
        if (st.kind === "short pause") continue;
        const stopId = `offline:${m}@${st.stopped_at}`;
        const cause = plainCause(st.main_alarm?.alarm_number ?? null, st.main_alarm ? plainAlarmText(st.main_alarm.alarm_number, st.main_alarm.message) : null);
        all.push({ stop_id: stopId, machine_id: m, program_name: friendlyProgram(st.program_name), stopped_at: st.stopped_at,
          restarted_at: st.restarted_at, down_seconds: st.down_seconds, ongoing: st.down_until_end, kind: st.kind, stopped_by: st.stopped_by,
          cause, main_alarm_number: st.main_alarm?.alarm_number ?? null });
        if (st.kind === "fault" && now - Date.parse(st.stopped_at) > Math.max(3000, (100 / SPEED) * 1000 + 1000)) this.investigateStop(m, stopId, st.stopped_at, st.main_alarm?.alarm_number ?? null);
      }
    }
    this.stopsState = all;
    this.emit("stops", { stops: this.stopsState, investigations: this.investigations });
    if (this.demo.state === "running" && this.machines.every((m) => this.investigations.some((i) => i.machine_id === m && (i.status === "done" || i.status === "failed")))) {
      if (this.timer) { clearInterval(this.timer); this.timer = null; }
      this.setDemo("finished", "Offline backup: reports are in. Press Reset to run again.");
    }
  }

  private async investigateStop(m: string, stopId: string, stoppedAt: string, alarm: string | null) {
    if (this.running.has(stopId) || this.investigations.some((i) => i.stop_id === stopId)) return;
    this.running.add(stopId);
    const from = Date.parse(stoppedAt) - (120 / SPEED) * 1000, to = Date.parse(stoppedAt) + (100 / SPEED) * 1000;
    // The same events the feed showed, in plain words; the AI reads exactly these, so the count matches.
    const items = this.feed.filter((f) => f.machine_id === m && Date.parse(f.t) >= from && Date.parse(f.t) <= to)
      .slice(-60).map((f) => ({ t: f.t, text: f.text }));
    const machine = (iso: string) => new Date(this.t0 + (Date.parse(iso) - this.t0) * SPEED).toISOString();
    const context = items.map((l) => `${localClock(machine(l.t))}  ${l.text}`);
    const inv: any = { stop_id: stopId, machine_id: m, status: "investigating", started_at: new Date().toISOString(),
      data_used: `${context.length} machine events (the 2 min before the stop)`, events_used: items };
    this.investigations.push(inv);
    this.emit("stops", { stops: this.stopsState, investigations: this.investigations });
    try {
      const approved = getApproved(m, alarm);
      if (approved) {
        await new Promise((r) => setTimeout(r, 2500));
        Object.assign(inv, fromApproved(approved, localClock(machine(stoppedAt)), items), { status: "done", analyzer: "approved report", finished_at: new Date().toISOString() });
        this.running.delete(stopId);
        this.emit("stops", { stops: this.stopsState, investigations: this.investigations });
        return;
      }
      const answer = await investigate(MACHINE_NAMES[m] ?? m, context, 25_000, localClock(machine(stoppedAt)));
      saveToCache(m, alarm, answer);
      Object.assign(inv, answer, { status: "done", analyzer: "ai", finished_at: new Date().toISOString() });
    } catch (e) {
      const cached = loadFromCache(m, alarm);
      if (cached) Object.assign(inv, cached, { events_used: items, key_events: [], status: "done", analyzer: "saved answer from an earlier run (AI not reachable)", finished_at: new Date().toISOString() });
      else Object.assign(inv, { status: "failed", error: `No AI report: ${(e as Error).message}`, finished_at: new Date().toISOString() });
    }
    this.running.delete(stopId);
    this.emit("stops", { stops: this.stopsState, investigations: this.investigations });
  }
}
