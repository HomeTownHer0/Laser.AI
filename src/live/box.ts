// Start and stop the Docker box (two replayed machines + collector) from the page's server.
// Only this Mac's page can ask for it (the server listens on localhost only).
import { execFile, spawnSync } from "node:child_process";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
const COMPOSE = ["compose", "-f", "docker/compose.yml"];

function docker(args: string[], timeoutMs = 120_000): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("docker", [...COMPOSE, ...args], { cwd: ROOT, timeout: timeoutMs }, (err, _out, stderr) =>
      err ? reject(new Error(String(stderr || err.message).trim().split("\n").at(-1))) : resolve());
  });
}

export function boxIsRunning(): boolean {
  const r = spawnSync("docker", [...COMPOSE, "ps", "--status", "running", "-q"], { cwd: ROOT, encoding: "utf8" });
  return r.status === 0 && r.stdout.trim().length > 0;
}

// Fresh containers, so both recordings replay from their very beginning.
export const startBox = () => docker(["up", "-d", "--force-recreate"]);
export const stopBox = () => docker(["stop", "-t", "2"]);
