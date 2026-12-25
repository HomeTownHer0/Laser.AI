// Stop the whole live demo: the page server and the machine box.
// Run it with:  npm run demo:stop
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
const PID_FILE = join(ROOT, "data", "web.pid");
const ok = (s: string) => console.log(`  \x1b[32m✓\x1b[0m ${s}`);

console.log("\nStopping the Laser Data demo\n");

// The page server: the one we started, plus any old copy still holding port 4321 (only ours).
const pids = new Set<string>();
if (existsSync(PID_FILE)) pids.add(readFileSync(PID_FILE, "utf8").trim());
for (const p of spawnSync("lsof", ["-nP", "-ti", "tcp:4321", "-sTCP:LISTEN"], { encoding: "utf8" }).stdout?.trim().split("\n") ?? []) if (p) pids.add(p);
let stopped = 0;
for (const pid of pids) {
  const cmd = spawnSync("ps", ["-o", "command=", "-p", pid], { encoding: "utf8" }).stdout;
  if (cmd.includes("src/web/server.ts")) { try { process.kill(Number(pid)); stopped++; } catch { /* already gone */ } }
}
rmSync(PID_FILE, { force: true });
ok(stopped ? "Page stopped" : "Page was not running");

if (spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0) {
  spawnSync("docker", ["compose", "-f", "docker/compose.yml", "down"], { cwd: ROOT, stdio: "ignore" });
  ok("Machine box stopped (no more data sent to the cloud database)");
} else {
  ok("Docker is not running, so the box is already stopped");
}
console.log("\nAll stopped. Live data in the cloud trims itself; npm run live:clean wipes it now.\n");
