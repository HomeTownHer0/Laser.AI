// The few things Windows does differently from a Mac when the demo starts and stops.
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const windows = process.platform === "win32";
const run = (cmd: string, args: string[]) => spawnSync(cmd, args, { encoding: "utf8", windowsHide: true }).stdout ?? "";

// Process ids of whatever is listening on a port.
export function pidsOnPort(port: number): string[] {
  if (!windows) return run("lsof", ["-nP", "-ti", `tcp:${port}`, "-sTCP:LISTEN"]).trim().split("\n").filter(Boolean);
  // A listening line has no other side yet (0.0.0.0:0). The word "LISTENING" itself changes with the Windows language.
  const listening = new RegExp(`^\\s*TCP\\s+\\S+:${port}\\s+(?:0\\.0\\.0\\.0|\\[::\\]):0\\s+.*?(\\d+)\\s*$`);
  return [...new Set(run("netstat", ["-ano"]).split("\n").flatMap((l) => listening.exec(l)?.[1] ?? []))];
}

// The full command a process was started with ("" if it is gone).
export function commandOf(pid: string): string {
  if (!/^\d+$/.test(pid)) return "";
  return windows
    ? run("powershell", ["-NoProfile", "-Command", `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`])
    : run("ps", ["-o", "command=", "-p", pid]);
}

export function openBrowser(url: string): void {
  if (windows) run("cmd", ["/c", "start", "", url]);
  else run("open", [url]);
}

export function openDockerDesktop(): void {
  if (!windows) { run("open", ["-a", "Docker"]); return; }
  const app = join(process.env.ProgramFiles ?? "C:\\Program Files", "Docker", "Docker", "Docker Desktop.exe");
  if (existsSync(app)) spawn(app, [], { detached: true, stdio: "ignore" }).unref();
}
