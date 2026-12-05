// Connection to the online logbook (Supabase Postgres).
// The password comes from .env on this Mac (made by `npm run setup:supabase`), never from git.
import { join } from "node:path";
import { existsSync } from "node:fs";
import pg from "pg";

const ENV = join(import.meta.dirname, "..", ".env");

export function supabaseConfig(): pg.PoolConfig {
  if (existsSync(ENV)) process.loadEnvFile(ENV);
  const e = process.env;
  if (!e.SUPABASE_DB_PASSWORD) throw new Error("No Supabase password found. Run `npm run setup:supabase` first.");
  return {
    host: e.SUPABASE_DB_HOST, port: Number(e.SUPABASE_DB_PORT ?? 5432), user: e.SUPABASE_DB_USER,
    database: e.SUPABASE_DB_NAME ?? "postgres", password: e.SUPABASE_DB_PASSWORD,
    ssl: { rejectUnauthorized: false }, // encrypted; Supabase's own certificate check is a later hardening step
  };
}

export function supabasePool(): pg.Pool {
  return new pg.Pool({ ...supabaseConfig(), max: 3 });
}
