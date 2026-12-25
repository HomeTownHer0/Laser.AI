// One-time setup for the live demo: connects this copy to YOUR OWN Supabase project.
// Run it with:  npm run setup:supabase
//
// It asks for two things from your Supabase project:
//   1. the "Session pooler" connection string (Supabase dashboard > Connect > Session pooler)
//   2. the database password (typed hidden, never shown on screen)
// Then it checks the connection, builds the tables if they are missing, saves the settings to .env
// (never into git: .env is in .gitignore) and makes the collector's own add-only login.
// Safe to run again: existing tables and data are left alone.
import { writeFileSync, existsSync, readFileSync, chmodSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";
import pg from "pg";
import { sslOptions } from "./supabase.ts";
import { RECORDINGS } from "./load-recording.ts";
import { SIGNALS } from "./signals.ts";

const ROOT = join(import.meta.dirname, "..");
const ENV = join(ROOT, ".env");
const TABLES = ["machines", "signals", "signal_readings", "alarm_events", "program_runs", "gas_incidents",
  "suppliers", "parts", "stock", "settings", "orders", "stops", "investigations"];

function stop(problem: string): never {
  console.log(`\n${problem}\nNothing saved.`);
  process.exit(1);
}

function ask(question: string, hidden = false): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) (rl as any)._writeToOutput = (s: string) => {
      if (s.includes(question)) process.stdout.write(s); // show the question, hide what is typed
    };
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write("\n");
      resolve(answer.trim());
    });
  });
}

// Settings already saved on this computer (if any), so running this again only needs the password.
if (existsSync(ENV)) process.loadEnvFile(ENV);
const saved = process.env.SUPABASE_DB_HOST && process.env.SUPABASE_DB_USER
  ? { host: process.env.SUPABASE_DB_HOST, user: process.env.SUPABASE_DB_USER } : null;

console.log(`
In your Supabase project, click "Connect" at the top, choose "Session pooler" and copy the connection string.
It looks like:  postgresql://postgres.abcd1234:[YOUR-PASSWORD]@aws-0-us-east-1.pooler.supabase.com:5432/postgres
Leave the password part as it is. You type the password in the next step.
`);
const pasted = await ask(saved ? "Paste the connection string (or just press Enter to keep the project you already use): " : "Paste the connection string: ");

let host: string, user: string;
if (!pasted && saved) ({ host, user } = saved);
else {
  const m = /^["']?postgres(?:ql)?:\/\/([^:\s]+):.*@([^@:/\s]+):(\d+)\/postgres/.exec(pasted);
  if (!m) stop("That is not a Supabase connection string. It should start with postgresql:// and end with /postgres.");
  if (!m[2].endsWith(".pooler.supabase.com") || m[3] !== "5432" || !/^postgres\.[a-z0-9]+$/.test(m[1]))
    stop('That is a different kind of connection. In the "Connect" window choose "Session pooler" (its address ends with .pooler.supabase.com:5432).');
  user = m[1];
  host = m[2];
}

const password = await ask("Paste the database password, then press Enter (it stays hidden): ", true);
if (!password) stop("No password given.");

const settings: Record<string, string> = {
  SUPABASE_DB_HOST: host, SUPABASE_DB_PORT: "5432", SUPABASE_DB_USER: user, SUPABASE_DB_NAME: "postgres", SUPABASE_DB_PASSWORD: password,
};

// Check it works before saving.
const client = new pg.Client({ host, port: 5432, user, database: "postgres", password, ssl: sslOptions(host), connectionTimeoutMillis: 10000 });
try { await client.connect(); }
catch (e) {
  stop(`Could not connect: ${(e as Error).message}\nCheck the connection string and the password. (Forgot it? Supabase > Database > Settings > Reset database password.)`);
}
console.log("Connected to your database.");

// Build the tables, but only in a database that has none of them yet.
try {
  const found = (await client.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = ANY($1)", [TABLES])).rows.map((r) => r.table_name as string);
  if (found.length === TABLES.length) console.log("The tables are already there. Left as they are.");
  else if (found.length > 0) {
    await client.end();
    stop(`This database already has other tables with the same names (${found.join(", ")}).\nUse a new, empty Supabase project so nothing of yours is touched.`);
  } else {
    await client.query("BEGIN");
    for (const f of ["schema.sql", "supabase-lockdown.sql", "supabase-views.sql"]) await client.query(readFileSync(join(ROOT, "db", f), "utf8"));
    await client.query("COMMIT");
    console.log(`Built ${TABLES.length} tables, locked to the public.`);
  }
  // The names of the two demo machines and their signals. Adds only; never overwrites.
  for (const r of RECORDINGS) await client.query("INSERT INTO machines (machine_id, display_name, data_source) VALUES ($1, $2, $3) ON CONFLICT (machine_id) DO NOTHING",
    [r.machine_id, r.display_name, "live demo"]);
  for (const [id, s] of Object.entries(SIGNALS)) await client.query("INSERT INTO signals (node_id, signal_path, data_type) VALUES ($1, $2, $3) ON CONFLICT (node_id) DO NOTHING",
    [id, s.path, s.dataType]);
} catch (e) { stop(`Could not build the tables: ${(e as Error).message}`); }
await client.end();

// Keep any other lines already in .env; replace ours. The password is quoted, so characters like # are safe.
const quote = ["'", '"', "`"].find((q) => !password.includes(q));
if (!quote) stop("The password has every kind of quote mark in it. Reset it in Supabase to a simpler one.");
const keep = existsSync(ENV)
  ? readFileSync(ENV, "utf8").split("\n").filter((l) => l.trim() && !l.startsWith("SUPABASE_DB_"))
  : [];
const lines = [...keep, ...Object.entries(settings).map(([k, v]) => `${k}=${k === "SUPABASE_DB_PASSWORD" ? quote + v + quote : v}`)];
writeFileSync(ENV, lines.join("\n") + "\n");
chmodSync(ENV, 0o600); // only your user on this computer can read it
console.log("Saved to .env on this computer (not in git).\n");

// The collector gets its own login that can only add data. Made fresh unless this project already has one.
const COLLECTOR = join(ROOT, "docker", "collector.env");
const ref = user.split(".")[1];
if (existsSync(COLLECTOR) && readFileSync(COLLECTOR, "utf8").includes(`collector_writer.${ref}\n`)) console.log("The collector already has its login.");
else {
  const env = { ...process.env, ...settings }; // the new settings win over anything loaded earlier
  const r = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", join(ROOT, "src", "setup-collector-login.ts")], { stdio: "inherit", env });
  if (r.status !== 0) { console.log("\nThe collector's login could not be made. Run:  npm run setup:collector-login"); process.exit(1); }
}
console.log("\nAll set. Start the live demo with:  npm run demo");
