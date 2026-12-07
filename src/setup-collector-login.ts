// Give the Docker collector its own database login that can ONLY ADD machine data.
// Run it with:  npm run setup:collector-login   (once; run again to change the password)
//
// It creates the role "collector_writer" with a new random password, lets it insert into the four
// tables the collector fills (and nothing else: it cannot read, change or delete anything), and writes
// the login to docker/collector.env (owner-only, never in git). The password is never printed.
import { randomBytes } from "node:crypto";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { supabaseConfig } from "./supabase.ts";

const ROLE = "collector_writer";
// Table -> its id column. "Add if not already there" needs to see ids only (never the data itself).
const TABLES: Record<string, string> = { machines: "machine_id", signals: "node_id", signal_readings: "reading_id", alarm_events: "event_id" };
const OUT = join(import.meta.dirname, "..", "docker", "collector.env");

const admin = supabaseConfig();
const client = new pg.Client(admin);
await client.connect();
const password = randomBytes(24).toString("base64url");

await client.query(`DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ROLE}') THEN CREATE ROLE ${ROLE} LOGIN; END IF;
END $$`);
const { rows } = await client.query("SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L', $1::text, $2::text) AS sql", [ROLE, password]);
await client.query(rows[0].sql);
await client.query(`GRANT USAGE ON SCHEMA public TO ${ROLE}`);
for (const [t, id] of Object.entries(TABLES)) {
  await client.query(`REVOKE ALL ON TABLE public.${t} FROM ${ROLE}`);
  await client.query(`GRANT INSERT ON TABLE public.${t} TO ${ROLE}`);
  await client.query(`GRANT SELECT (${id}) ON TABLE public.${t} TO ${ROLE}`);
  // Tables are locked (row level security), so the role also needs an "insert only" door on each.
  await client.query(`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = '${t}' AND policyname = 'collector_insert_only') THEN
      CREATE POLICY collector_insert_only ON public.${t} FOR INSERT TO ${ROLE} WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = '${t}' AND policyname = 'collector_see_ids') THEN
      CREATE POLICY collector_see_ids ON public.${t} FOR SELECT TO ${ROLE} USING (true);
    END IF;
  END $$`);
}
await client.end();

const user = `${ROLE}.${String(admin.user).split(".")[1]}`;
writeFileSync(OUT, [
  `# Collector's own database login: can only ADD machine data. Made by npm run setup:collector-login. Never commit.`,
  `SUPABASE_DB_HOST=${admin.host}`, `SUPABASE_DB_PORT=${admin.port}`, `SUPABASE_DB_NAME=${admin.database}`,
  `SUPABASE_DB_USER=${user}`, `SUPABASE_DB_PASSWORD=${password}`, ``,
].join("\n"));
chmodSync(OUT, 0o600);

// Prove it: adding works, reading and deleting do not.
const test = new pg.Client({ ...admin, user, password });
await test.connect();
const results: string[] = [];
await test.query(`INSERT INTO signals (node_id, signal_path, data_type) VALUES ('59', 'x', 'x') ON CONFLICT (node_id) DO NOTHING`);
results.push("add data: allowed");
for (const [what, sql] of [["read orders", "SELECT * FROM orders LIMIT 1"], ["read machine data", "SELECT value_json FROM signal_readings LIMIT 1"],
  ["delete machine data", "DELETE FROM signal_readings WHERE false"], ["change settings", "UPDATE settings SET setting_value = setting_value WHERE false"]] as const) {
  try { await test.query(sql); results.push(`${what}: ALLOWED (unexpected)`); } catch { results.push(`${what}: refused`); }
}
await test.end();
console.log(`Collector login "${ROLE}" ready (saved to docker/collector.env, owner-only, not in git).`);
for (const r of results) console.log(`  ${r}`);
