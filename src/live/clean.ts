// Wipe ALL live data from the online logbook (rows the Docker box made, ids starting with "live:").
// The original recordings, stockroom, orders and settings are not touched.
// Run it with:  npm run live:clean
import { supabasePool } from "../supabase.ts";
import { deleteLiveRows } from "./cleanup.ts";

const pool = supabasePool();
const removed = await deleteLiveRows(pool, null);
console.log(`Removed live data: ${removed.readings} readings, ${removed.alarms} alarms, ${removed.stops} stops (and their AI investigations).`);
const size = await pool.query("SELECT pg_size_pretty(pg_database_size(current_database())) AS s");
console.log(`Online logbook size now: ${size.rows[0].s} (free plan limit: 500 MB). Recording data kept.`);
await pool.end();
