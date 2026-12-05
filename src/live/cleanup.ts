// Keeps the online logbook small. Only rows made from live Docker data ("live:" ids) are ever removed;
// the original recording rows and everything else are never touched.
import type pg from "pg";

// Keep this many hours of live data (set LIVE_KEEP_HOURS in .env to change it).
export const KEEP_HOURS = Number(process.env.LIVE_KEEP_HOURS ?? 1);

export async function deleteLiveRows(pool: pg.Pool | pg.Client, olderThan: Date | null) {
  const cut = olderThan ? olderThan.toISOString() : null;
  // Investigations go with their stop (ON DELETE CASCADE).
  const stops = await pool.query(`DELETE FROM stops WHERE stop_id LIKE 'live:%' AND ($1::timestamptz IS NULL OR stopped_at < $1)`, [cut]);
  const readings = await pool.query(`DELETE FROM signal_readings WHERE reading_id LIKE 'live:%' AND ($1::timestamptz IS NULL OR source_time < $1)`, [cut]);
  const alarms = await pool.query(`DELETE FROM alarm_events WHERE event_id LIKE 'live:%' AND ($1::timestamptz IS NULL OR occurred_at < $1)`, [cut]);
  return { stops: stops.rowCount ?? 0, readings: readings.rowCount ?? 0, alarms: alarms.rowCount ?? 0 };
}
