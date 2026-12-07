// One-time setup: saves the Supabase database password into .env on this Mac
// (never into git: .env is in .gitignore) and checks that it works.
// Run it with:  npm run setup:supabase
// The password is typed (pasted) here, hidden, and never shown on screen.
import { writeFileSync, existsSync, readFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import pg from "pg";
import { sslOptions } from "./supabase.ts";

const ENV = join(import.meta.dirname, "..", ".env");
const PROJECT_REF = "ugcnypiglgywyhqrcakh"; // Supabase project laser-data-mvp
const HOST = "aws-1-us-east-2.pooler.supabase.com"; // Supabase "session pooler", US East (Ohio)

function askHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    (rl as any)._writeToOutput = (s: string) => {
      if (s.includes(question)) process.stdout.write(s); // show the question, hide what is typed
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write("\n");
      resolve(answer.trim());
    });
  });
}

const password = await askHidden("Paste the Supabase database password, then press Enter (it stays hidden): ");
if (!password) {
  console.log("Nothing pasted. Nothing saved.");
  process.exit(1);
}

const settings = {
  SUPABASE_DB_HOST: HOST,
  SUPABASE_DB_PORT: "5432",
  SUPABASE_DB_USER: `postgres.${PROJECT_REF}`,
  SUPABASE_DB_NAME: "postgres",
  SUPABASE_DB_PASSWORD: password,
};

// Check it works before saving.
const client = new pg.Client({
  host: settings.SUPABASE_DB_HOST, port: Number(settings.SUPABASE_DB_PORT), user: settings.SUPABASE_DB_USER,
  database: settings.SUPABASE_DB_NAME, password, ssl: sslOptions(settings.SUPABASE_DB_HOST), connectionTimeoutMillis: 10000,
});
try {
  await client.connect();
  const r = await client.query("SELECT COUNT(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'");
  console.log(`Connected to the online database. It has ${r.rows[0].n} tables.`);
  await client.end();
} catch (e) {
  console.log(`That did not work: ${(e as Error).message}`);
  console.log("Nothing saved. Check the password and run this again.");
  process.exit(1);
}

// Keep any other lines already in .env; replace ours.
const keep = existsSync(ENV)
  ? readFileSync(ENV, "utf8").split("\n").filter((l) => l.trim() && !l.startsWith("SUPABASE_DB_"))
  : [];
const lines = [...keep, ...Object.entries(settings).map(([k, v]) => `${k}=${v}`)];
writeFileSync(ENV, lines.join("\n") + "\n");
chmodSync(ENV, 0o600); // only your Mac user can read it
console.log("Saved to .env on this Mac (not in git). Done.");
