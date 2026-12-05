// One command to start the whole live demo, with a pre-flight check first.
// Run it with:  npm run demo        (stop with: npm run demo:stop)
//
// Checks, in order, each with a plain fix if something is wrong:
//   1. Node.js version   2. Supabase password + database awake   3. Docker Desktop running
//   4. AI sign-in        5. Port 4321 free
// Then: clears old live data, starts the box (2 machines + collector), starts the page, opens the browser.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, openSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { supabaseConfig } from "../supabase.ts";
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
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

console.log("\nLaser Data demo: pre-flight check\n");

// 1. Node.js
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 13)) fail(`Node.js ${process.versions.node} is too old.`, "Install Node.js 22.13 or newer from nodejs.org.");
ok(`Node.js ${process.versions.node}`);

// 2. Supabase
let pool: pg.Pool;
try { pool = new pg.Pool({ ...supabaseConfig(), max: 2, connectionTimeoutMillis: 15000 }); }
catch { fail("No Supabase password on this Mac.", "Run: npm run setup:supabase"); }
try {
  const r = await pool!.query("SELECT COUNT(*)::int AS n FROM machines");
  ok(`Cloud database reachable (${r.rows[0].n} machines)`);
} catch (e) {
  const msg = (e as Error).message;
  if (/password authentication/i.test(msg)) fail("The Supabase password was not accepted.", "Run: npm run setup:supabase  (reset the password in Supabase first if needed)");
  fail(`Cannot reach the cloud database (${msg}).`,
    "Check the internet connection. If the project was paused for inactivity, open supabase.com, pick laser-data-mvp and click Restore, then try again.");
}

// 3. Docker Desktop
const dockerUp = () => spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0;
if (spawnSync("which", ["docker"]).status !== 0) fail("Docker is not installed.", "Install Docker Desktop from docker.com.");
if (!dockerUp()) {
  console.log("    Docker Desktop is not running. Starting it…");
  spawnSync("open", ["-a", "Docker"]);
  for (let i = 0; i < 45 && !dockerUp(); i++) await wait(2000);
  if (!dockerUp()) fail("Docker Desktop did not start.", "Open the Docker app yourself, wait until it says \"Engine running\", then run npm run demo again.");
}
ok("Docker Desktop running");

// 4. AI sign-in (a tiny test question; a warning only, the demo still runs without AI)
const analyzer = analyzerName();
if (analyzer === "off") warn("AI is switched off (AI_ANALYZER=off): the page will show the plain-code cause only.");
else if (analyzer === "claude-code" && !findClaudeBinary()) warn("Claude Code not found: install it, then run npm run ai:login. The demo runs without the AI write-up.");
else {
  console.log("    Checking the AI sign-in (takes a few seconds)…");
  try {
    await investigate("laser", ["00:00:00.0  Program running", "00:00:05.0  ALARM ON Error 1: Test message, please answer briefly"]);
    ok(`AI ready (${analyzer === "anthropic-api" ? "Claude API key" : "your Claude login"})`);
  } catch (e) {
    warn(`AI not ready: ${(e as Error).message} The demo runs; the AI card will show the plain-code cause.`);
  }
}

// 5. Port 4321: stop an old copy of our own page server; refuse to touch anything else.
const holders = spawnSync("lsof", ["-nP", "-ti", "tcp:4321", "-sTCP:LISTEN"], { encoding: "utf8" }).stdout.trim().split("\n").filter(Boolean);
for (const pid of holders) {
  const cmd = spawnSync("ps", ["-o", "command=", "-p", pid], { encoding: "utf8" }).stdout;
  if (cmd.includes("src/web/server.ts")) { process.kill(Number(pid)); ok("Stopped an old copy of the page"); }
  else fail(`Port 4321 is used by another program: ${cmd.trim()}`, "Close that program, then run npm run demo again.");
}
if (holders.length === 0) ok("Port 4321 free");

// Start fresh
const removed = await deleteLiveRows(pool!, null);
ok(`Cleared old live data (${removed.readings + removed.alarms} rows), recordings kept`);
await pool!.end();

console.log("\nStarting\n");
try {
  execFileSync("docker", ["compose", "-f", "docker/compose.yml", "up", "-d", "--build", "--force-recreate"], { cwd: ROOT, stdio: "ignore" });
} catch { fail("The machine box did not start.", "Run: npm run box:up   and read the message it prints."); }
ok("Machine box started: TruLaser, TruLaser Center and the collector (10x speed)");

const out = openSync(LOG_FILE, "a");
const web = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "src/web/server.ts"],
  { cwd: ROOT, detached: true, stdio: ["ignore", out, out] });
web.unref();
writeFileSync(PID_FILE, String(web.pid));
let up = false;
for (let i = 0; i < 30 && !up; i++) {
  await wait(1000);
  up = await fetch(URL).then((r) => r.ok).catch(() => false);
}
if (!up) fail("The page did not start.", `Look at ${LOG_FILE} for the reason, or run npm run web to see it.`);
ok(`Page running at ${URL}`);

spawnSync("open", [URL]);
console.log(`
Ready. The browser is opening ${URL}.
Data appears within a few seconds; the first faults come in about a minute and repeat about every 90 seconds.

When you are done:  npm run demo:stop
`);
process.exit(0);
