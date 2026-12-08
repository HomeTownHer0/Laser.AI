// Connection to the online logbook (Supabase Postgres).
// The password comes from .env on this Mac (made by `npm run setup:supabase`), never from git.
import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import pg from "pg";

const ENV = join(import.meta.dirname, "..", ".env");
// Supabase's certificate authority (download from the Supabase dashboard: Database > Settings > SSL configuration).
export const CA_FILE = join(import.meta.dirname, "..", "data", "supabase-ca.crt");

// Encrypted always. With the CA file present, the server's certificate is also checked (no impostor server).
export function sslOptions(host?: string): pg.ConnectionConfig["ssl"] {
  if (existsSync(CA_FILE)) return { ca: readFileSync(CA_FILE, "utf8"), rejectUnauthorized: true, servername: host };
  return { rejectUnauthorized: false };
}

export function supabaseConfig(): pg.PoolConfig {
  if (existsSync(ENV)) process.loadEnvFile(ENV);
  const e = process.env;
  if (!e.SUPABASE_DB_PASSWORD) throw new Error("No Supabase password found. Run `npm run setup:supabase` first.");
  return {
    host: e.SUPABASE_DB_HOST, port: Number(e.SUPABASE_DB_PORT ?? 5432), user: e.SUPABASE_DB_USER,
    database: e.SUPABASE_DB_NAME ?? "postgres", password: e.SUPABASE_DB_PASSWORD,
    ssl: sslOptions(e.SUPABASE_DB_HOST),
  };
}

export function supabasePool(): pg.Pool {
  const pool = new pg.Pool({ ...supabaseConfig(), max: 3 });
  // If the database drops an idle connection (network blip, database restart), log it and carry on:
  // the pool opens a fresh connection next time instead of the whole page server stopping.
  pool.on("error", (e) => console.error(`database connection dropped (will reconnect): ${e.message}`));
  return pool;
}
