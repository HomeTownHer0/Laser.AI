// The live engine, running inside the dashboard server on this Mac.
// Every second it reads what the Docker collector has sent to Supabase ("live:" rows) and:
//   1. turns new rows into plain-English feed lines for the page,
//   2. runs the stop rules on the last few minutes (same rules as the Mac stop finder),
//      saving live stops into Supabase,
//   3. when a FAULT appears, starts an AI investigation and saves the answer into Supabase.
// It reads the machine data only. The only things it writes are live stops and investigations.
import type pg from "pg";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findStops, STOP_SIGNAL_NODES, type AlarmRow, type SignalRow } from "../stop-rules.ts";
import { describeAlarm, describeReading, FEED_NODES, friendlyProgram, plainAlarmText, type FeedLine } from "../plain-events.ts";
import { plainCause } from "../plain-causes.ts";
import { analyzerName, investigate, localClock } from "./investigate.ts";
import { deleteLiveRows, KEEP_HOURS } from "./cleanup.ts";
import { fromApproved, getApproved, setApproved, toApproved } from "./approved.ts";
import { boxIsRunning, startBox, stopBox } from "./box.ts";

export const MACHINE_NAMES: Record<string, string> = { trulaser: "TruLaser", "trulaser-center": "TruLaser Center" };
export const ROLES: Record<string, string> = { trulaser: "Laser cutting machine", "trulaser-center": "Laser with automation cell" };
// How much faster than real time the machines are playing. The demo box replays the recordings
// fast (docker/replay-*.xml, 25x). For a real machine set LIVE_REPLAY_SPEED=1 in .env.
const SPEED = Number(process.env.LIVE_REPLAY_SPEED ?? 25);
const STOP_WINDOW_MS = 10 * 60_000;      // stop rules look at the last 10 minutes (wall clock)
const CONTEXT_MS = (120 / SPEED) * 1000; // the AI gets the 2 minutes of machine time before the stop
const AFTER_MS = (100 / SPEED) * 1000;   // the AI also sees ~100 s of machine time after the stop (e.g. a supply that keeps falling)
const SETTLE_MS = Math.max(3_000, AFTER_MS + 1_000); // wait for those events to arrive before investigating
// The recording starting over (the control coming back on) ends a demo run for that machine.
const RESTART = /Control (was )?switched on|Connection to the control interrupted/;

export interface FeedItem extends FeedLine { id: string; machine_id: string; t: string }
type Listener = (event: string, data: unknown) => void;

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : (v as string));

export class LiveEngine {
  private listeners = new Set<Listener>();
  private sentIds = new Set<string>();
  private cursor = new Map<string, string>();
  private feed: FeedItem[] = [];
  private stopsState: any[] = [];
  private investigationsState: any[] = [];
  private pipeline: any = {};
  private machines: string[] = [];
  private running = new Set<string>();
  private written = new Map<string, string>();
  // Presenter control: ready -> starting -> running -> finished (report on screen) -> reset -> ready
  private demo: { state: "ready" | "starting" | "running" | "finished" | "resetting"; startedAt: string | null; message: string } =
    { state: "ready", startedAt: null, message: "" };
  private runStart: string = new Date().toISOString();
  // Per machine: when its recording started over after the fault. Nothing after that point is shown or used,
  // so the fault and its report stay on screen until Reset.
  private endedAt = new Map<string, string>();
  private boxStopped = false;

  private pool: pg.Pool;
  constructor(pool: pg.Pool) { this.pool = pool; }

  subscribe(fn: Listener) {
    this.listeners.add(fn);
    fn("hello", this.snapshot());
    return () => this.listeners.delete(fn);
  }
  private emit(event: string, data: unknown) { for (const l of this.listeners) l(event, data); }

  snapshot() {
    return {
      machines: this.machines.map((id) => ({ machine_id: id, name: MACHINE_NAMES[id] ?? id, role: ROLES[id] ?? "" })),
      feed: this.feed.slice(-1200), stops: this.stopsState, investigations: this.investigationsState, pipeline: this.pipeline,
      analyzer: analyzerName(), demo: this.demo, speed: SPEED, runStart: this.runStart,
    };
  }

  async start() {
    this.machines = (await this.pool.query("SELECT machine_id FROM machines ORDER BY machine_id")).rows.map((r) => r.machine_id);
    // If the box is already running (someone started it by hand), show it as a running demo.
    if (boxIsRunning()) {
      this.runStart = new Date(Date.now() - 3 * 60_000).toISOString();
      this.demo = { state: "running", startedAt: this.runStart, message: "" };
    }
    for (const m of this.machines) this.cursor.set(m, this.runStart);
    // Three independent loops, so a slow one never holds up the live feed.
    const every = (ms: number, fn: () => Promise<void>, name: string) => {
      const run = async () => {
        try { await fn(); } catch (e) { console.error(`live engine (${name}):`, (e as Error).message); }
        setTimeout(run, ms);
      };
      run();
    };
    every(400, () => this.updateFeed(), "feed");
    every(5000, () => this.updatePipeline(), "pipeline");
    every(2000, () => this.updateStops(), "stops");
    // Every 5 minutes: drop live rows older than LIVE_KEEP_HOURS (default 1 hour), so Supabase never fills up.
    // Never touch the current run: its stops and reports stay until the presenter presses Reset,
    // even if the page sits paused for hours.
    every(5 * 60_000, async () => {
      const keepFrom = Math.min(Date.now() - KEEP_HOURS * 3600_000, Date.parse(this.runStart));
      const r = await deleteLiveRows(this.pool, new Date(keepFrom));
      if (r.readings + r.alarms + r.stops) console.log(`Trimmed live data older than ${KEEP_HOURS} h: ${r.readings} readings, ${r.alarms} alarms, ${r.stops} stops.`);
    }, "trim");
  }

  // The replay plays SPEED times faster than the machine did; turn a wall-clock time back into machine time.
  private machineIso(iso: string) {
    const start = Date.parse(this.runStart);
    return new Date(start + (Date.parse(iso) - start) * SPEED).toISOString();
  }

  private setDemo(state: LiveEngine["demo"]["state"], message = "") {
    this.demo = { state, startedAt: this.demo.startedAt, message };
    if (state === "running" || state === "starting") this.demo.startedAt = this.runStart;
    this.emit("demo", { ...this.demo, runStart: this.runStart, speed: SPEED });
  }

  // Start button: clean slate, then start the two machines and the collector from the beginning.
  async startDemo() {
    if (this.demo.state === "starting" || this.demo.state === "running") return this.demo;
    await this.clearAll();
    this.setDemo("starting", "Starting the machines…");
    try { await startBox(); } catch (e) { this.setDemo("ready", `Could not start the machines: ${(e as Error).message}`); return this.demo; }
    this.setDemo("running");
    return this.demo;
  }

  // Reset button: stop the machines, wipe the live data, back to Ready.
  async resetDemo() {
    this.setDemo("resetting", "Resetting…");
    await stopBox().catch(() => {});
    await this.clearAll();
    this.setDemo("ready");
    return this.demo;
  }

  // Presenter: lock in (or release) the report shown for a stop, for every future run of the same fault.
  approveReport(stopId: string, approve: boolean) {
    const stop = this.stopsState.find((x) => x.stop_id === stopId);
    const inv = this.investigationsState.find((i) => i.stop_id === stopId);
    if (!stop || !inv) throw new Error("That report is no longer on screen.");
    if (!approve) { setApproved(stop.machine_id, stop.main_alarm_number, null); return { approved: false }; }
    if (inv.status !== "done") throw new Error("The report is not finished yet.");
    setApproved(stop.machine_id, stop.main_alarm_number, toApproved(inv, localClock(this.machineIso(stop.stopped_at))));
    return { approved: true };
  }

  private async clearAll() {
    await deleteLiveRows(this.pool, null);
    this.runStart = new Date().toISOString();
    for (const m of this.machines) this.cursor.set(m, this.runStart);
    this.feed = []; this.sentIds.clear(); this.written.clear(); this.endedAt.clear(); this.boxStopped = false;
    this.stopsState = []; this.investigationsState = [];
    this.emit("hello", this.snapshot());
  }

  // When every machine has faulted and its AI report is finished, stop the machines and keep the reports up.
  private async checkFinished() {
    if (this.demo.state !== "running") return;
    const done = this.machines.every((m) => this.stopsState.some((s) => s.machine_id === m && s.kind === "fault" &&
      this.investigationsState.some((i) => i.stop_id === s.stop_id && (i.status === "done" || i.status === "failed"))));
    const tooLong = Date.now() - Date.parse(this.runStart) > 5 * 60_000; // safety net
    if (done || tooLong) {
      await stopBox().catch(() => {});
      this.setDemo("finished", done ? "" : "Stopped after 5 minutes.");
    }
  }

  private async updateFeed() {
    // 1. New feed lines.
    const fresh: FeedItem[] = [];
    for (const m of this.machines) {
      const since = this.cursor.get(m)!;
      const r = await this.pool.query(`
        SELECT reading_id AS id, node_id, source_time AS t, value_number, value_text, value_json FROM signal_readings
        WHERE machine_id = $1 AND reading_id LIKE 'live:%' AND source_time >= $2 AND node_id = ANY($3)
        ORDER BY source_time LIMIT 500`, [m, since, FEED_NODES]);
      const a = await this.pool.query(`
        SELECT event_id AS id, occurred_at AS t, alarm_number, level, is_active, message FROM alarm_events
        WHERE machine_id = $1 AND event_id LIKE 'live:%' AND occurred_at >= $2 ORDER BY occurred_at LIMIT 500`, [m, since]);
      const lines: FeedItem[] = [];
      for (const row of r.rows) {
        if (this.sentIds.has(row.id)) continue;
        this.sentIds.add(row.id);
        const line = describeReading(row);
        if (line) lines.push({ ...line, id: row.id, machine_id: m, t: iso(row.t) });
      }
      for (const row of a.rows) {
        if (this.sentIds.has(row.id)) continue;
        this.sentIds.add(row.id);
        const line = describeAlarm(row);
        if (line) lines.push({ ...line, id: row.id, machine_id: m, t: iso(row.t) });
      }
      const fault = this.stopsState.find((x) => x.machine_id === m && x.kind === "fault");
      for (const line of lines.sort((x, y) => x.t.localeCompare(y.t))) {
        if (this.endedAt.has(m) && line.t >= this.endedAt.get(m)!) continue;
        if (fault && line.t > fault.stopped_at && RESTART.test(line.text)) { this.endedAt.set(m, line.t); continue; }
        fresh.push(line);
      }
      const latest = [...r.rows.map((x) => iso(x.t)), ...a.rows.map((x) => iso(x.t))].sort().at(-1);
      if (latest) this.cursor.set(m, latest);
    }
    if (fresh.length) {
      fresh.sort((x, y) => x.t.localeCompare(y.t));
      this.feed.push(...fresh);
      if (this.feed.length > 1200) this.feed.splice(0, this.feed.length - 1200);
      if (this.sentIds.size > 20000) this.sentIds = new Set(this.feed.map((f) => f.id));
      this.emit("feed", fresh);
    }
  }

  private async updatePipeline() {
    {
      const p = await this.pool.query(`
        SELECT machine_id, COUNT(*)::int AS n, MAX(source_time) AS last FROM signal_readings
        WHERE reading_id LIKE 'live:%' GROUP BY machine_id`);
      const pa = await this.pool.query(`SELECT machine_id, COUNT(*)::int AS n, MAX(occurred_at) AS last FROM alarm_events WHERE event_id LIKE 'live:%' GROUP BY machine_id`);
      const per: Record<string, { events: number; last: string | null }> = {};
      for (const m of this.machines) per[m] = { events: 0, last: null };
      for (const row of [...p.rows, ...pa.rows]) {
        const e = per[row.machine_id] ?? (per[row.machine_id] = { events: 0, last: null });
        e.events += row.n;
        const last = iso(row.last);
        if (!e.last || last > e.last) e.last = last;
      }
      this.pipeline = { per_machine: per, now: new Date().toISOString() };
      this.emit("pipeline", this.pipeline);
    }
  }

  private async updateStops() {
    if (this.demo.state === "ready" || this.demo.state === "resetting") return;
    const now = Date.now();
    const windowStart = new Date(now - STOP_WINDOW_MS).toISOString();
    const from = windowStart > this.runStart ? windowStart : this.runStart;
    const all: any[] = [];
    for (const m of this.machines) {
      const until = this.endedAt.get(m) ?? "9999-12-31T00:00:00Z";
      const sig = await this.pool.query(`
        SELECT reading_id AS id, node_id, source_time, value_number, value_text FROM signal_readings
        WHERE machine_id = $1 AND reading_id LIKE 'live:%' AND source_time >= $2 AND source_time < $4 AND node_id = ANY($3)`, [m, from, STOP_SIGNAL_NODES, until]);
      const al = await this.pool.query(`
        SELECT event_id AS id, occurred_at, alarm_identifier, alarm_number, level, message, is_active FROM alarm_events
        WHERE machine_id = $1 AND event_id LIKE 'live:%' AND occurred_at >= $2 AND occurred_at < $3`, [m, from, until]);
      const signals: SignalRow[] = sig.rows.map((r) => ({ ...r, source_time: iso(r.source_time) }));
      const alarms: AlarmRow[] = al.rows.map((r) => ({ ...r, occurred_at: iso(r.occurred_at) }));
      const dataEnd = this.endedAt.get(m) ?? new Date(now).toISOString();
      for (const st of findStops(signals, alarms, dataEnd, SPEED)) {
        if (st.kind === "short pause") continue;
        // Ignore a stop that began before our 10-minute window and is cut off.
        const stopId = `live:${m}@${st.stopped_at}`;
        const cause = plainCause(st.main_alarm?.alarm_number ?? null, st.main_alarm ? plainAlarmText(st.main_alarm.alarm_number, st.main_alarm.message) : null);
        // Only write when something changed (an ongoing stop refreshes its time down every 10 s), so each round stays quick.
        const sig = JSON.stringify([st.restarted_at, st.kind, st.stopped_by, st.main_alarm?.id, st.window_alarms.length,
          st.down_until_end ? Math.floor(now / 10_000) : st.down_seconds]);
        if (this.written.get(stopId) !== sig) {
        this.written.set(stopId, sig);
        await this.pool.query(`
          INSERT INTO stops (stop_id, machine_id, run_id, program_name, stopped_at, restarted_at, down_seconds, down_until_end,
                             stopped_by, kind, outcome, alarm_count, main_alarm_number, main_alarm_text, alarms, is_simulated)
          VALUES ($1,$2,NULL,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,0)
          ON CONFLICT (stop_id) DO UPDATE SET restarted_at = EXCLUDED.restarted_at, down_seconds = EXCLUDED.down_seconds,
            down_until_end = EXCLUDED.down_until_end, stopped_by = EXCLUDED.stopped_by, kind = EXCLUDED.kind, outcome = EXCLUDED.outcome,
            alarm_count = EXCLUDED.alarm_count, main_alarm_number = EXCLUDED.main_alarm_number, main_alarm_text = EXCLUDED.main_alarm_text,
            alarms = EXCLUDED.alarms, program_name = COALESCE(EXCLUDED.program_name, stops.program_name)`,
          [stopId, m, st.program_name, st.stopped_at, st.restarted_at, st.down_seconds, st.down_until_end ? 1 : 0, st.stopped_by,
           st.kind, st.outcome, st.window_alarms.length, st.main_alarm?.alarm_number ?? null, st.main_alarm?.message ?? null,
           st.window_alarms.map((a) => `${a.occurred_at.slice(11, 19)} ${a.level} ${a.alarm_number}: ${a.message}`).join(" | ") || null]);
        }
        all.push({ stop_id: stopId, machine_id: m, program_name: friendlyProgram(st.program_name), stopped_at: st.stopped_at, restarted_at: st.restarted_at,
          down_seconds: st.down_seconds, ongoing: st.down_until_end, kind: st.kind, stopped_by: st.stopped_by, cause,
          main_alarm_number: st.main_alarm?.alarm_number ?? null });
        // Start the AI in the background; the loop carries on while it thinks.
        if (st.kind === "fault" && now - Date.parse(st.stopped_at) > SETTLE_MS) {
          this.maybeInvestigate(m, stopId, st.stopped_at, st.main_alarm?.alarm_number ?? null)
            .catch((e) => console.error("investigation:", (e as Error).message));
        }
      }
    }
    this.stopsState = all.sort((a, b) => a.stopped_at.localeCompare(b.stopped_at));
    if (this.written.size > 2000) this.written.clear();
    await this.refreshInvestigations();
    await this.checkFinished();
  }

  // Send the latest investigations to the page right away (also called the moment the AI answers).
  private async refreshInvestigations() {
    const inv = await this.pool.query(`SELECT * FROM investigations WHERE started_at >= $1 ORDER BY started_at`, [this.runStart]);
    this.investigationsState = inv.rows.map((r) => ({ ...r, started_at: iso(r.started_at), finished_at: iso(r.finished_at), checks: safeJson(r.checks), timeline: safeJson(r.timeline), key_events: safeJson(r.key_events), events_used: safeJson(r.events_used) }));
    this.emit("stops", { stops: this.stopsState, investigations: this.investigationsState });
  }

  private async maybeInvestigate(machineId: string, stopId: string, stoppedAt: string, alarmNumber: string | null) {
    if (this.running.has(stopId)) return;
    const existing = await this.pool.query("SELECT 1 FROM investigations WHERE stop_id = $1", [stopId]);
    if (existing.rowCount) return;
    this.running.add(stopId);
    const startedAt = new Date().toISOString();
    const insert = (status: string, x: Record<string, any> = {}) => this.pool.query(`
      INSERT INTO investigations (stop_id, machine_id, status, analyzer, started_at, finished_at, headline, what_happened, likely_cause,
                                  where_to_look, checks, context_used, error, timeline, confidence, confidence_reason, key_events, data_used, events_used,
                                  case_reasoning, case_conclusion)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
      ON CONFLICT (stop_id) DO UPDATE SET status = EXCLUDED.status, analyzer = EXCLUDED.analyzer, finished_at = EXCLUDED.finished_at,
        headline = EXCLUDED.headline, what_happened = EXCLUDED.what_happened, likely_cause = EXCLUDED.likely_cause,
        where_to_look = EXCLUDED.where_to_look, checks = EXCLUDED.checks, context_used = EXCLUDED.context_used, error = EXCLUDED.error,
        timeline = EXCLUDED.timeline, confidence = EXCLUDED.confidence, confidence_reason = EXCLUDED.confidence_reason,
        key_events = EXCLUDED.key_events, data_used = EXCLUDED.data_used, events_used = EXCLUDED.events_used,
        case_reasoning = EXCLUDED.case_reasoning, case_conclusion = EXCLUDED.case_conclusion`,
      [stopId, machineId, status, x.analyzer ?? analyzerName(), startedAt, x.finished_at ?? null, x.headline ?? null,
       x.what_happened ?? null, x.likely_cause ?? null, x.where_to_look ?? null, x.checks ? JSON.stringify(x.checks) : null,
       x.context_used ?? null, x.error ?? null, x.timeline ? JSON.stringify(x.timeline) : null, x.confidence ?? null,
       x.confidence_reason ?? null, x.key_events ? JSON.stringify(x.key_events) : null, x.data_used ?? null, x.events_used ? JSON.stringify(x.events_used) : null, x.case_reasoning ?? null, x.case_conclusion ?? null]);
    let context: string[] = [];
    let items: { t: string; text: string }[] = [];
    let dataUsed = "";
    try {
      ({ ai: context, items } = await this.contextLines(machineId, stoppedAt));
      dataUsed = context.length
        ? `${context.length} machine events (the ${Math.round(CONTEXT_MS * SPEED / 60000)} min before the stop)`
        : "no events";
      await insert("investigating", { context_used: context.join("\n"), data_used: dataUsed, events_used: items });
      await this.refreshInvestigations();
      this.emit("investigating", { stop_id: stopId, machine_id: machineId });
      const stopClock = localClock(this.machineIso(stoppedAt));
      const approved = getApproved(machineId, alarmNumber);
      if (approved) {
        // A presenter approved a report for this fault: show that same report (with this run's times).
        await new Promise((r) => setTimeout(r, 2500));
        await insert("done", { ...fromApproved(approved, stopClock, items), analyzer: "approved report", context_used: context.join("\n"),
          data_used: dataUsed, events_used: items, finished_at: new Date().toISOString() });
        return;
      }
      const answer = await investigate(MACHINE_NAMES[machineId] ?? machineId, context, 120_000, stopClock);
      saveToCache(machineId, alarmNumber, answer);
      await insert("done", { ...answer, context_used: context.join("\n"), data_used: dataUsed, events_used: items, finished_at: new Date().toISOString() });
    } catch (e) {
      // AI unreachable (for example no internet)? Fall back to the last answer saved on this Mac for the same fault.
      const cached = loadFromCache(machineId, alarmNumber);
      if (cached) await insert("done", { ...cached, analyzer: "saved answer from an earlier run (AI not reachable)", context_used: context.join("\n"), data_used: dataUsed, events_used: items, key_events: [], finished_at: new Date().toISOString() });
      else await insert("failed", { error: (e as Error).message, finished_at: new Date().toISOString() });
    } finally {
      this.running.delete(stopId);
      await this.refreshInvestigations().catch(() => {});
      await this.checkFinished().catch(() => {});
    }
  }


  // The events the AI is given: the minute before the stop and a few seconds after, oldest first.
  // The events the AI is given: 2 min (machine time) before the stop and ~100 s after, oldest first.
  // Returns the lines the AI reads and the same events in plain words for the page (same count, same order).
  private async contextLines(machineId: string, stoppedAt: string): Promise<{ ai: string[]; items: { t: string; text: string }[] }> {
    const from = new Date(Date.parse(stoppedAt) - CONTEXT_MS).toISOString();
    const to = new Date(Math.min(Date.parse(stoppedAt) + AFTER_MS, Date.parse(this.endedAt.get(machineId) ?? "9999-12-31T00:00:00Z") - 1)).toISOString();
    const r = await this.pool.query(`
      SELECT source_time AS t, node_id, value_number, value_text, value_json FROM signal_readings
      WHERE machine_id = $1 AND reading_id LIKE 'live:%' AND source_time BETWEEN $2 AND $3 AND node_id = ANY($4)`, [machineId, from, to, FEED_NODES]);
    const a = await this.pool.query(`
      SELECT occurred_at AS t, alarm_number, level, is_active, message FROM alarm_events
      WHERE machine_id = $1 AND event_id LIKE 'live:%' AND occurred_at BETWEEN $2 AND $3`, [machineId, from, to]);
    const lines: { t: string; ai: string; text: string }[] = [];
    for (const row of r.rows) { const d = describeReading(row); if (d) lines.push({ t: iso(row.t), ai: d.text, text: d.text }); }
    for (const row of a.rows) {
      if (row.level !== "Error" && row.level !== "Warning") continue;
      const plain = plainAlarmText(row.alarm_number, row.message);
      lines.push({ t: iso(row.t), ai: `${row.is_active ? "ALARM ON" : "alarm off"} ${row.level} ${row.alarm_number}: ${row.message ?? ""}`,
        text: row.is_active ? `${row.level === "Error" ? "Alarm" : "Warning"}: ${plain}` : `Cleared: ${plain}` });
    }
    const kept = lines.sort((x, y) => x.t.localeCompare(y.t)).slice(-80);
    return { ai: kept.map((l) => `${localClock(this.machineIso(l.t))}  ${l.ai}`), items: kept.map((l) => ({ t: l.t, text: l.text })) };
  }

}

// The last good AI answer for each machine + fault, kept on this Mac (data/ai-cache.json) as an offline backup.
const CACHE_FILE = join(import.meta.dirname, "..", "..", "data", "ai-cache.json");
function readCache(): Record<string, unknown> { try { return JSON.parse(readFileSync(CACHE_FILE, "utf8")); } catch { return {}; } }
export function saveToCache(machineId: string, alarm: string | null, answer: unknown) {
  const c = readCache(); c[`${machineId}|${alarm}`] = answer;
  try { writeFileSync(CACHE_FILE, JSON.stringify(c, null, 2)); } catch { /* not critical */ }
}
export function loadFromCache(machineId: string, alarm: string | null): any { return readCache()[`${machineId}|${alarm}`] ?? null; }

function safeJson(s: unknown) { try { return typeof s === "string" ? JSON.parse(s) : s; } catch { return s; } }
