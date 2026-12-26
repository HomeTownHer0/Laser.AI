// The AI investigation of a fault. Pluggable: pick with AI_ANALYZER in .env.
//
//   claude-code    (default) runs Claude Code on this Mac in "print" mode, using YOUR Claude login
//                  (subscription). No API key. One-time setup: npm run ai:login
//   anthropic-api  calls the Claude API directly with ANTHROPIC_API_KEY (pay as you go).
//   off            no AI: the page shows the plain-code cause only.
//
// Safety: the AI gets only text (the events around the stop). It has NO tools: it cannot run
// commands, read files, browse, or write anything. Our server stores its answer.
import { spawn } from "node:child_process";
import { askProvider, loadAiSettings, aiHealth, logAiActivity, PROVIDERS } from "./ai-providers.ts";
import { readdirSync, existsSync, mkdtempSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";

export interface Investigation {
  headline: string;
  what_happened: string;
  timeline: { time: string; event: string }[];
  likely_cause: string;
  where_to_look: string;
  checks: string[];
  key_events: { line: number }[];
  case_reasoning: string;
  case_conclusion: string;
  sure?: "high" | "medium" | "low"; // the AI's own confidence; Auto asks a stronger model when it's low
  analyzer?: string; // which model wrote it (shown on the report), or why a backup wrote it
}

// Clock time on this Mac (same as the page shows), e.g. "05:17:56.42". The AI sees these, not UTC.
export function localClock(iso: string): string {
  const d = new Date(iso);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(Math.floor(d.getMilliseconds() / 10))}`;
}

export function analyzerName(): string {
  const connected = loadAiSettings();
  if (connected.provider !== "claude-login") return `${connected.provider}:${connected.model ?? ""}`;
  return (process.env.AI_ANALYZER ?? "claude-code").trim();
}

export function buildPrompt(machineName: string, contextLinesIn: string[], stopClock?: string): string {
  const contextLines = contextLinesIn.map((l, i) => `[${i + 1}] ${l}`);
  return [
    `You help a laser service engineer. A ${machineName} just stopped cutting.`,
    `Below are the machine's own events around the stop (before it, and the short time after it), oldest first, exactly as collected (read-only) from the machine.`,
    `Each line: [line number] clock time, what happened. Alarm numbers are TRUMPF message numbers.`,
    ...(stopClock ? [`The program stopped at ${stopClock}. Alarms within about 5 seconds after that moment are the machine reporting why`,
      `it stopped and count as the cause. Errors that come later did not cause the stop; treat them as consequences or separate issues.`] : []),
    ``,
    ...contextLines,
    ``,
    `Investigate like a service engineer: what happened, in what order, and the most likely reason. Only use what is in`,
    `these events. Separate the ROOT CAUSE from SYMPTOMS: warnings that were already cleared before the stop are background,`,
    `not the cause, unless they directly connect to it. Ask what changed just before the stop (a program was started or`,
    `restarted, a sheet was or was NOT loaded, an operator action). Known laser pattern: if height control drives the Z axis`,
    `onto its lower limit right after a program starts, the head most likely found no metal under it, for example the program`,
    `ran over a scrap skeleton or an already cut sheet instead of a fresh full sheet (check whether a new sheet was loaded and`,
    `the skeleton removed since the last program), a missing sheet, or a wrong sheet position.`,
    `Again: only use what is in`,
    `these events; you see alarms and states, not sensor readings, so say "likely" where you infer. Write for a shop floor:`,
    `plain English, no alarm numbers, no dates. Times: copy the clock times exactly as written in the events (hh:mm:ss.ss).`,
    `Order: events with the same clock second happened at the same moment; never say "then", "after" or "moments later" between them.`,
    `Reply with ONLY this JSON, nothing else:`,
    `{"headline": "max 10 words",`,
    ` "what_happened": "2 short sentences",`,
    ` "timeline": [{"time": "hh:mm:ss.ss", "event": "3 to 4 steps that led to the stop, oldest first, max 10 words each"}],`,
    ` "likely_cause": "1 sentence, max 25 words",`,
    ` "where_to_look": "shop supply | machine | handling | operator",`,
    ` "checks": ["exactly 3 things to check, most likely first, max 12 words each; do not start with the word Check"],`,
    ` "case_facts": [the [line numbers] of the 2 to 5 errors or warnings that are the key facts of the case, in time order; include any that got worse after the stop],`,
    ` "case_reasoning": "1 to 2 short sentences, professional and plain: what these facts point to when taken together (connect them; do not just repeat each alarm)",`,
    ` "case_conclusion": "1 short sentence: the most likely cause and where to look",`,
    ` "sure": "high, medium or low: how sure you are of the root cause from these events alone; say high only if the events clearly show it; say medium or low if several alarms could explain it"}`,
  ].join("\n");
}

function parseAnswer(text: string): Investigation {
  const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  const a = JSON.parse(json);
  if (!a.headline || !a.what_happened || !a.likely_cause || !Array.isArray(a.checks)) throw new Error("AI answer was not in the expected shape");
  return {
    headline: String(a.headline), what_happened: String(a.what_happened),
    timeline: Array.isArray(a.timeline) ? a.timeline.slice(0, 6).map((x: any) => ({ time: String(x.time ?? ""), event: String(x.event ?? "") })) : [],
    likely_cause: String(a.likely_cause),
    where_to_look: String(a.where_to_look ?? ""), checks: a.checks.map(String).slice(0, 5),
    key_events: (Array.isArray(a.case_facts) ? a.case_facts : []).slice(0, 6)
      .map((n: any) => ({ line: Number(String(typeof n === "object" ? n.line : n).replace(/\D/g, "")) }))
      .filter((k: any) => Number.isFinite(k.line) && k.line > 0),
    case_reasoning: String(a.case_reasoning ?? ""),
    case_conclusion: String(a.case_conclusion ?? ""),
    sure: (["high", "medium", "low"].includes(String(a.sure).toLowerCase()) ? String(a.sure).toLowerCase() : "medium") as Investigation["sure"],
  };
}

// Find Claude Code: CLAUDE_BIN, then the usual install places, then the copy inside the Claude desktop app.
export function findClaudeBinary(): string | null {
  if (process.env.CLAUDE_BIN && existsSync(process.env.CLAUDE_BIN)) return process.env.CLAUDE_BIN;
  for (const p of [join(homedir(), ".local", "bin", "claude"), join(homedir(), ".local", "bin", "claude.exe"), join(homedir(), ".claude", "local", "claude"), "/opt/homebrew/bin/claude", "/usr/local/bin/claude"]) {
    if (existsSync(p)) return p;
  }
  const base = join(homedir(), "Library", "Application Support", "Claude", "claude-code");
  if (!existsSync(base)) return null;
  const versions = readdirSync(base).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  for (const v of versions) {
    for (const build of readdirSync(join(base, v))) {
      const bin = join(base, v, build, "claude.app", "Contents", "MacOS", "claude");
      if (existsSync(bin)) return bin;
    }
  }
  return null;
}

function runClaudeCode(prompt: string, timeoutMs: number, model = process.env.CLAUDE_MODEL ?? "sonnet"): Promise<Investigation> {
  const bin = findClaudeBinary();
  if (!bin) return Promise.reject(new Error("Claude Code was not found on this computer."));
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY; // make sure it uses the Claude login, not a key
  const args = [
    "-p", prompt, "--output-format", "json", "--max-turns", "1", "--model", model,
    // No tools at all: text in, text out.
    "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
    "--disallowedTools", "Bash", "Edit", "Write", "Read", "Glob", "Grep", "WebFetch", "WebSearch", "Task", "NotebookEdit", "TodoWrite",
  ];
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd: mkdtempSync(join(tmpdir(), "laser-ai-")), env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
    child.on("close", () => {
      clearTimeout(timer);
      try {
        const r = JSON.parse(out);
        if (r.is_error) return reject(new Error(/log ?in/i.test(r.result ?? "") ? "Claude Code is not logged in. Run: npm run ai:login" : String(r.result)));
        resolve(parseAnswer(String(r.result)));
      } catch (e) {
        reject(new Error(`Claude Code gave no usable answer. ${(e as Error).message} ${err.slice(0, 200)}`));
      }
    });
  });
}

async function runAnthropicApi(prompt: string, timeoutMs: number): Promise<Investigation> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("No ANTHROPIC_API_KEY in .env.");
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    signal: AbortSignal.timeout(timeoutMs),
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: process.env.ANTHROPIC_MODEL ?? "claude-sonnet-5-5", max_tokens: 1200, messages: [{ role: "user", content: prompt }] }),
  });
  const body: any = await res.json();
  if (!res.ok) throw new Error(`Claude API: ${body?.error?.message ?? res.status}`);
  return parseAnswer(body.content.map((c: any) => c.text ?? "").join(""));
}

// "Work Smarter": the cheapest model that's good enough. Haiku writes the report; unless Haiku is fully sure
// (for example several unrelated alarms at once), Sonnet writes it instead. Picking a fixed model skips this.
export const AUTO = { cheap: { id: "claude-haiku-5-5", alias: "haiku", name: "Claude Haiku 5.5" }, strong: { id: "claude-sonnet-5-5", alias: "sonnet", name: "Claude Sonnet 5.5" } };
const NAMES: Record<string, string> = { "claude-haiku-5-5": "Claude Haiku 5.5", "claude-sonnet-5-5": "Claude Sonnet 5.5", "claude-opus-5-5": "Claude Opus 5.5", "claude-fable-5-2": "Claude Fable 5.2" };

export async function withAuto(ask: (which: typeof AUTO.cheap) => Promise<Investigation>): Promise<Investigation> {
  const first = await ask(AUTO.cheap);
  if (first.sure === "high") return { ...first, analyzer: `${AUTO.cheap.name} (Work Smarter)` };
  console.log("Auto: Haiku wasn't sure, asking Sonnet.");
  const second = await ask(AUTO.strong);
  return { ...second, analyzer: `${AUTO.strong.name} (Work Smarter: Haiku wasn't sure)` };
}

export async function investigate(machineName: string, contextLines: string[], timeoutMs = 120_000, stopClock?: string): Promise<Investigation> {
  const prompt = buildPrompt(machineName, contextLines, stopClock);
  // A shop's own connected AI ("Connect your AI" on the page) comes first.
  const connected = loadAiSettings();
  const loginModel = process.env.CLAUDE_MODEL ?? (connected.provider === "claude-login" && connected.model && connected.model !== "auto" ? connected.model : null);
  const viaLogin = () => loginModel
    ? runClaudeCode(prompt, timeoutMs, loginModel).then((a) => ({ ...a, analyzer: loginModel === "sonnet" ? "Claude Sonnet 5.5" : `Claude (${loginModel})` }))
    : withAuto((m) => runClaudeCode(prompt, timeoutMs, m.alias));
  if (connected.provider === "none") throw new Error("No AI is connected. Press Connect AI at the top right to pick one.");
  if (connected.provider !== "claude-login") {
    // Ask the connected AI. If its answer comes back in a broken format (not a key problem),
    // ask once more and remind it to send clean JSON before falling back to the login.
    const viaKey = async (model?: string): Promise<Investigation> => {
      const s = model ? { ...connected, model } : connected;
      try { return parseAnswer(await askProvider(s, prompt, timeoutMs)); }
      catch (e) {
        if (!(e instanceof SyntaxError) && !/expected shape/.test((e as Error).message)) throw e;
        try { return parseAnswer(await askProvider(s, `${prompt}\n\nYour last reply was not valid JSON. Reply with ONLY valid JSON this time: escape any double quotes inside text with a backslash.`, timeoutMs)); }
        catch (e2) { throw new Error(e2 instanceof SyntaxError || /expected shape/.test((e2 as Error).message) ? "The AI's answer came back in a broken format twice." : (e2 as Error).message); }
      }
    };
    try {
      const auto = connected.provider === "anthropic" && (connected.model ?? "auto") === "auto";
      const answer = auto ? await withAuto((m) => viaKey(m.id))
        : { ...(await viaKey()), analyzer: NAMES[connected.model ?? ""] ?? PROVIDERS[connected.provider]?.label ?? connected.provider };
      aiHealth.lastOkAt = new Date().toISOString(); delete aiHealth.lastError;
      logAiActivity(machineName, answer.analyzer ?? connected.provider, false);
      return answer;
    } catch (e) {
      // The shop's key didn't work this time (wrong key, no credit, provider down): fall back to the
      // Claude login on this Mac so the report still arrives, and remember why for the Connect AI page.
      aiHealth.lastFailAt = new Date().toISOString(); aiHealth.lastError = (e as Error).message;
      console.error("Connected AI failed, using the Claude login instead:", aiHealth.lastError);
      const answer = await viaLogin();
      logAiActivity(machineName, "Claude login", true);
      return { ...answer, analyzer: `${answer.analyzer} via your Claude login (your key failed)` };
    }
  }
  switch (analyzerName()) {
    case "anthropic-api": return runAnthropicApi(prompt, timeoutMs);
    case "off": throw new Error("AI is switched off (AI_ANALYZER=off).");
    default: { const answer = await viaLogin(); logAiActivity(machineName, "Claude login", false); return answer; }
  }
}
