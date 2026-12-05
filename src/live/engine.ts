// The live engine, running inside the dashboard server on this Mac.
// Every second it reads what the Docker collector has sent to Supabase ("live:" rows) and:
//   1. turns new rows into plain-English feed lines for the page,
//   2. runs the stop rules on the last few minutes (same rules as the Mac stop finder),
//      saving live stops into Supabase,
//   3. when a FAULT appears, starts an AI investigation and saves the answer into Supabase.
// It reads the machine data only. The only things it writes are live stops and investigations.
import type pg from "pg";
import { findStops, STOP_SIGNAL_NODES, type AlarmRow, type SignalRow } from "../stop-rules.ts";
import { describeAlarm, describeReading, FEED_NODES, plainAlarmText, type FeedLine } from "../plain-events.ts";
import { plainCause } from "../plain-causes.ts";
import { analyzerName, investigate } from "./investigate.ts";
import { deleteLiveRows, KEEP_HOURS } from "./cleanup.ts";

export const MACHINE_NAMES: Record<string, string> = { trulaser: "TruLaser", "trulaser-center": "TruLaser Center" };
const ROLES: Record<string, string> = { trulaser: "Laser cutting machine", "trulaser-center": "Laser with automation cell" };
// How much faster than real time the machines are playing. The demo box replays the recordings
// at 10x (docker/replay-*.xml). For a real machine set LIVE_REPLAY_SPEED=1 in .env.
const SPEED = Number(process.env.LIVE_REPLAY_SPEED ?? 10);
const STOP_WINDOW_MS = 10 * 60_000;      // stop rules look at the last 10 minutes (wall clock)
const CONTEXT_MS = (120 / SPEED) * 1000; // the AI gets the 2 minutes of machine time before the stop
const SETTLE_MS = 5_000;                 // wait for the alarm that explains the stop to arrive
const SAME_FAULT_REUSE_MS = 15 * 60_000; // the same fault again within 15 min reuses the last investigation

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
  private tick = 0;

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
      feed: this.feed.slice(-200), stops: this.stopsState, investigations: this.investigationsState, pipeline: this.pipeline,
      analyzer: analyzerName(),
    };
  }

  async start() {
    this.machines = (await this.pool.query("SELECT machine_id FROM machines ORDER BY machine_id")).rows.map((r) => r.machine_id);
    const since = new Date(Date.now() - 3 * 60_000).toISOString(); // on start, show the last 3 minutes
    for (const m of this.machines) this.cursor.set(m, since);
    // Three independent loops, so a slow one never holds up the live feed.
    const every = (ms: number, fn: () => Promise<void>, name: string) => {
      const run = async () => {
        try { await fn(); } catch (e) { console.error(`live engine (${name}):`, (e as Error).message); }
        setTimeout(run, ms);
      };
      run();
    };
    every(1000, () => this.updateFeed(), "feed");
    every(5000, () => this.updatePipeline(), "pipeline");
    every(2000, () => this.updateStops(), "stops");
    // Every 5 minutes: drop live rows older than LIVE_KEEP_HOURS (default 1 hour), so Supabase never fills up.
    every(5 * 60_000, async () => {
      const r = await deleteLiveRows(this.pool, new Date(Date.now() - KEEP_HOURS * 3600_000));
      if (r.readings + r.alarms + r.stops) console.log(`Trimmed live data older than ${KEEP_HOURS} h: ${r.readings} readings, ${r.alarms} alarms, ${r.stops} stops.`);
    }, "trim");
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
      for (const row of r.rows) {
        if (this.sentIds.has(row.id)) continue;
        this.sentIds.add(row.id);
        const line = describeReading(row);
        if (line) fresh.push({ ...line, id: row.id, machine_id: m, t: iso(row.t) });
      }
      for (const row of a.rows) {
        if (this.sentIds.has(row.id)) continue;
        this.sentIds.add(row.id);
        const line = describeAlarm(row);
        if (line) fresh.push({ ...line, id: row.id, machine_id: m, t: iso(row.t) });
      }
      const latest = [...r.rows.map((x) => iso(x.t)), ...a.rows.map((x) => iso(x.t))].sort().at(-1);
      if (latest) this.cursor.set(m, latest);
    }
    if (fresh.length) {
      fresh.sort((x, y) => x.t.localeCompare(y.t));
      this.feed.push(...fresh);
      if (this.feed.length > 600) this.feed.splice(0, this.feed.length - 600);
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
    const now = Date.now();
    const from = new Date(now - STOP_WINDOW_MS).toISOString();
    const all: any[] = [];
    for (const m of this.machines) {
      const sig = await this.pool.query(`
        SELECT reading_id AS id, node_id, source_time, value_number, value_text FROM signal_readings
        WHERE machine_id = $1 AND reading_id LIKE 'live:%' AND source_time >= $2 AND node_id = ANY($3)`, [m, from, STOP_SIGNAL_NODES]);
      const al = await this.pool.query(`
        SELECT event_id AS id, occurred_at, alarm_identifier, alarm_number, level, message, is_active FROM alarm_events
        WHERE machine_id = $1 AND event_id LIKE 'live:%' AND occurred_at >= $2`, [m, from]);
      const signals: SignalRow[] = sig.rows.map((r) => ({ ...r, source_time: iso(r.source_time) }));
      const alarms: AlarmRow[] = al.rows.map((r) => ({ ...r, occurred_at: iso(r.occurred_at) }));
      const dataEnd = new Date(now).toISOString();
      for (const st of findStops(signals, alarms, dataEnd, SPEED)) {
        if (st.kind === "short pause") continue;
        // Ignore a stop that began before our 10-minute window and is cut off.
        const stopId = `live:${m}@${st.stopped_at}`;
        const cause = plainCause(st.main_alarm?.alarm_number ?? null, st.main_alarm ? plainAlarmText(st.main_alarm.alarm_number, st.main_alarm.message) : null);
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
        all.push({ stop_id: stopId, machine_id: m, program_name: st.program_name, stopped_at: st.stopped_at, restarted_at: st.restarted_at,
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
    const inv = await this.pool.query(`SELECT * FROM investigations WHERE started_at >= $1 ORDER BY started_at`, [new Date(now - STOP_WINDOW_MS).toISOString()]);
    this.investigationsState = inv.rows.map((r) => ({ ...r, started_at: iso(r.started_at), finished_at: iso(r.finished_at), checks: safeJson(r.checks) }));
    this.emit("stops", { stops: this.stopsState, investigations: this.investigationsState });
  }

  private async maybeInvestigate(machineId: string, stopId: string, stoppedAt: string, alarmNumber: string | null) {
    if (this.running.has(stopId)) return;
    const existing = await this.pool.query("SELECT 1 FROM investigations WHERE stop_id = $1", [stopId]);
    if (existing.rowCount) return;
    this.running.add(stopId);
    const startedAt = new Date().toISOString();
    const insert = (status: string, extra: Record<string, unknown> = {}) => this.pool.query(`
      INSERT INTO investigations (stop_id, machine_id, status, analyzer, started_at, finished_at, headline, what_happened, likely_cause,
                                  where_to_look, checks, context_used, error)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
      ON CONFLICT (stop_id) DO UPDATE SET status = EXCLUDED.status, finished_at = EXCLUDED.finished_at, headline = EXCLUDED.headline,
        what_happened = EXCLUDED.what_happened, likely_cause = EXCLUDED.likely_cause, where_to_look = EXCLUDED.where_to_look,
        checks = EXCLUDED.checks, context_used = EXCLUDED.context_used, error = EXCLUDED.error`,
      [stopId, machineId, status, extra.analyzer ?? analyzerName(), startedAt, extra.finished_at ?? null, extra.headline ?? null,
       extra.what_happened ?? null, extra.likely_cause ?? null, extra.where_to_look ?? null,
       extra.checks ? JSON.stringify(extra.checks) : null, extra.context_used ?? null, extra.error ?? null]);
    try {
      // Same fault on the same machine recently (the replay loops)? Reuse that answer instead of asking again.
      const prior = await this.pool.query(`
        SELECT i.* FROM investigations i JOIN stops s ON s.stop_id = i.stop_id
        WHERE i.machine_id = $1 AND i.status = 'done' AND s.main_alarm_number IS NOT DISTINCT FROM $2 AND i.started_at >= $3
        ORDER BY i.started_at DESC LIMIT 1`, [machineId, alarmNumber, new Date(Date.now() - SAME_FAULT_REUSE_MS).toISOString()]);
      if (prior.rowCount) {
        const p = prior.rows[0];
        const base = String(p.analyzer).replace(/ \(same fault.*$/, "");
        await insert("done", { ...p, analyzer: `${base} (same fault as before, answer reused)`, checks: safeJson(p.checks), finished_at: new Date().toISOString() });
        return;
      }
      const context = await this.contextLines(machineId, stoppedAt);
      await insert("investigating", { context_used: context.join("\n") });
      this.emit("investigating", { stop_id: stopId, machine_id: machineId });
      const answer = await investigate(MACHINE_NAMES[machineId] ?? machineId, context);
      await insert("done", { ...answer, context_used: context.join("\n"), finished_at: new Date().toISOString() });
    } catch (e) {
      await insert("failed", { error: (e as Error).message, finished_at: new Date().toISOString() });
    } finally {
      this.running.delete(stopId);
    }
  }

  // The events the AI is given: the minute before the stop and a few seconds after, oldest first.
  private async contextLines(machineId: string, stoppedAt: string): Promise<string[]> {
    const from = new Date(Date.parse(stoppedAt) - CONTEXT_MS).toISOString();
    const to = new Date(Date.parse(stoppedAt) + SETTLE_MS).toISOString();
    const r = await this.pool.query(`
      SELECT source_time AS t, node_id, value_number, value_text, value_json FROM signal_readings
      WHERE machine_id = $1 AND reading_id LIKE 'live:%' AND source_time BETWEEN $2 AND $3 AND node_id = ANY($4)`, [machineId, from, to, FEED_NODES]);
    const a = await this.pool.query(`
      SELECT occurred_at AS t, alarm_number, level, is_active, message FROM alarm_events
      WHERE machine_id = $1 AND event_id LIKE 'live:%' AND occurred_at BETWEEN $2 AND $3`, [machineId, from, to]);
    const lines: { t: string; s: string }[] = [];
    for (const row of r.rows) { const d = describeReading(row); if (d) lines.push({ t: iso(row.t), s: d.text }); }
    for (const row of a.rows) {
      if (row.level !== "Error" && row.level !== "Warning") continue;
      lines.push({ t: iso(row.t), s: `${row.is_active ? "ALARM ON" : "alarm off"} ${row.level} ${row.alarm_number}: ${row.message ?? ""}` });
    }
    return lines.sort((x, y) => x.t.localeCompare(y.t)).slice(-60).map((l) => `${l.t.slice(11, 22)}  ${l.s}`);
  }
}

function safeJson(s: unknown) { try { return typeof s === "string" ? JSON.parse(s) : s; } catch { return s; } }
