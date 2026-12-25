// One command to start the whole live demo, with a pre-flight check first.
// Run it with:  npm run demo        (stop with: npm run demo:stop)
//
// npm run demo:offline needs no accounts: the first time, it builds its local copy of the machine data itself.
//
// Checks, in order, each with a plain fix if something is wrong:
//   1. Node.js version   2. Supabase password + database awake   3. Docker Desktop running
//   4. AI sign-in        5. Port 4321 free
// Then: clears old live data, starts the box (2 machines + collector), starts the page, opens the browser.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, openSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { CA_FILE, supabaseConfig } from "../supabase.ts";
import { deleteLiveRows } from "../live/cleanup.ts";
import { analyzerName, findClaudeBinary, investigate } from "../live/investigate.ts";

const ROOT = join(import.meta.dirname, "..", "..");
const PID_FILE = join(ROOT, "data", "web.pid");
const LOG_FILE = join(ROOT, "data", "web.log");
const URL = "http://localhost:4321";

const ok = (s: string) => console.log(`  \x1b[32m✓\x1b[0m ${s}`);
const warn = (s: string) => console.log(`  \x1b[33m!\x1b[0m ${s}`);
function fail(problem: string, fix: string): never {
  console.log(`  \x1b[31m✗ ${problem}\x1b[0m\n    Fix: ${fix}\n\nDemo not started.`);
  process.exit(1);
}
if (process.platform === "win32") fail("This demo runs on a Mac only for now, not on Windows.", "Use a Mac.");
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

let offline = process.argv.includes("--offline");
console.log(`\nLaser Data demo: pre-flight check${offline ? " (offline backup mode)" : ""}\n`);

// 1. Node.js
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 13)) fail(`Node.js ${process.versions.node} is too old.`, "Install Node.js 22.13 or newer from nodejs.org.");
ok(`Node.js ${process.versions.node}`);

// 2. Supabase (if it can't be reached, fall back to the offline backup instead of giving up)
let pool: pg.Pool | null = null;
if (!offline) {
  try { pool = new pg.Pool({ ...supabaseConfig(), max: 2, connectionTimeoutMillis: 10000 }); }
  catch { fail("This copy is not connected to a Supabase database yet.", "Run: npm run setup:supabase\n    Or try it with no accounts: npm run demo:offline"); }
  try {
    const r = await pool!.query("SELECT COUNT(*)::int AS n FROM machines");
    ok(`Cloud database reachable (${r.rows[0].n} machines)`);
    if (existsSync(CA_FILE)) ok("Database certificate checked (it really is your Supabase)");
    else warn("Database certificate not checked yet: in Supabase open Database > Settings > SSL configuration, download the certificate, save it as data/supabase-ca.crt");
    // Hand the certificate to the collector box too (its own login file, never in git).
    const collectorEnv = join(ROOT, "docker", "collector.env");
    if (existsSync(collectorEnv)) {
      const lines = readFileSync(collectorEnv, "utf8").split("\n").filter((l) => l && !l.startsWith("SUPABASE_CA_B64="));
      if (existsSync(CA_FILE)) lines.push(`SUPABASE_CA_B64=${readFileSync(CA_FILE).toString("base64")}`);
      writeFileSync(collectorEnv, lines.join("\n") + "\n");
    } else {
      fail("The collector has no login of its own yet.", "Run: npm run setup:collector-login");
    }
  } catch (e) {
    const msg = (e as Error).message;
    if (/password authentication/i.test(msg)) fail("The Supabase password was not accepted.", "Run: npm run setup:supabase  (reset the password in Supabase first if needed)");
    warn(`Cannot reach the cloud database (${msg}).`);
    warn("Switching to OFFLINE BACKUP: the demo plays from the copy on this Mac. (If Supabase was paused, open supabase.com and click Restore.)");
    await pool!.end().catch(() => {});
    pool = null;
    offline = true;
  }
}
if (offline && !existsSync(join(ROOT, "data", "laser.db"))) {
  console.log("    First run: loading the two machine recordings (a few seconds)…");
  const r = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", join(ROOT, "src", "load-recording.ts")], { cwd: ROOT, encoding: "utf8" });
  if (r.status !== 0) rmSync(join(ROOT, "data", "laser.db"), { force: true }); // no half-loaded copy left behind
  if (r.status !== 0) fail("The recordings could not be loaded.", `Run npm run db:load to see why. ${String(r.stderr).trim().split("\n").at(-1)}`);
}
if (offline) ok("Offline backup: using the copy on this Mac (data/laser.db)");

// 3. Docker Desktop (not needed offline)
if (!offline) {
const dockerUp = () => spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0;
if (spawnSync("which", ["docker"]).status !== 0) fail("Docker is not installed.", "Install Docker Desktop from docker.com.");
if (!dockerUp()) {
  console.log("    Docker Desktop is not running. Starting it…");
  spawnSync("open", ["-a", "Docker"]);
  for (let i = 0; i < 45 && !dockerUp(); i++) await wait(2000);
  if (!dockerUp()) fail("Docker Desktop did not start.", "Open the Docker app yourself, wait until it says \"Engine running\", then run npm run demo again.");
}
ok("Docker Desktop running");
}

// 4. AI sign-in (a tiny test question; a warning only, the demo still runs without AI)
const analyzer = analyzerName();
if (analyzer === "off") warn("AI is switched off (AI_ANALYZER=off): the page will show the plain-code cause only.");
else if (analyzer === "claude-code" && !findClaudeBinary()) warn("No AI connected. That's fine: the page shows the basic cause of each stop. For full reports, click the AI button on the page and paste a key, or install Claude Code and run npm run ai:login.");
else {
  console.log("    Checking the AI sign-in (takes a few seconds)…");
  try {
    await investigate("laser", ["00:00:00.0  Program running", "00:00:05.0  ALARM ON Error 1: Test message, please answer briefly"], 45_000);
    ok(`AI ready (${analyzer === "anthropic-api" ? "Claude API key" : "your Claude login"})`);
  } catch (e) {
    warn(`AI not ready: ${(e as Error).message} The demo runs; the AI card will show the plain-code cause.`);
  }
}

// 5. Port 4321: stop an old copy of our own page server; refuse to touch anything else.
const holders = spawnSync("lsof", ["-nP", "-ti", "tcp:4321", "-sTCP:LISTEN"], { encoding: "utf8" }).stdout?.trim().split("\n").filter(Boolean) ?? [];
for (const pid of holders) {
  const cmd = spawnSync("ps", ["-o", "command=", "-p", pid], { encoding: "utf8" }).stdout;
  if (cmd.includes("src/web/server.ts")) { process.kill(Number(pid)); ok("Stopped an old copy of the page"); }
  else fail(`Port 4321 is used by another program: ${cmd.trim()}`, "Close that program, then run npm run demo again.");
}
if (holders.length === 0) ok("Port 4321 free");

// Start fresh
if (pool) {
  const removed = await deleteLiveRows(pool, null);
  ok(`Cleared old live data (${removed.readings + removed.alarms} rows), recordings kept`);
  await pool.end();
}

console.log("\nStarting\n");
if (!offline) try {
  console.log("    Preparing the machine box (the first time can take a few minutes)…");
  // Build the box now (quick after the first time) but leave it off: the page's Start button runs it.
  execFileSync("docker", ["compose", "-f", "docker/compose.yml", "build"], { cwd: ROOT, stdio: "ignore" });
  execFileSync("docker", ["compose", "-f", "docker/compose.yml", "stop", "-t", "2"], { cwd: ROOT, stdio: "ignore" });
} catch { fail("The machine box could not be prepared.", "Run: npm run box:up   and read the message it prints."); }
if (!offline) ok("Machine box ready: TruLaser, TruLaser Center and the collector (starts when you press Start demo)");

const out = openSync(LOG_FILE, "a");
const web = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "src/web/server.ts", ...(offline ? ["--offline"] : [])],
  { cwd: ROOT, detached: true, stdio: ["ignore", out, out] });
web.unref();
writeFileSync(PID_FILE, String(web.pid));
let up = false;
for (let i = 0; i < 30 && !up; i++) {
  await wait(1000);
  up = await fetch(URL).then((r) => r.ok).catch(() => false);
}
if (!up) fail("The page did not start.", `Look at ${LOG_FILE} for the reason, or run npm run web to see it.`);
ok(`Page running at ${URL}${offline ? " (OFFLINE BACKUP)" : ""}`);

spawnSync("open", [URL]);
console.log(`
Ready. The browser is opening ${URL}.
Press "Start demo" on the page. The faults come in about 40 seconds; when both AI reports are in, the
machines pause and the reports stay on screen. Press "Reset" to get ready for the next run.

When you are done:  npm run demo:stop
`);
process.exit(0);
