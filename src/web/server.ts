// The live demo dashboard, served on this Mac only (localhost).
// Run it with:  npm run web   then open http://localhost:4321
//
//   Docker collector → Supabase → this server (live engine: feed, stop finder, AI investigation) → page
//
// The page never talks to the database itself. It listens to /api/live (a live stream from this
// server), and the server reads Supabase with the password from .env. The password never reaches
// the browser, and Supabase stays locked to the public.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { supabasePool } from "../supabase.ts";
import { LiveEngine } from "../live/engine.ts";
import { OfflineEngine } from "../live/offline-engine.ts";
import { aiHealth, listModels, loadAiSettings, publicAiStatus, saveAiSettings, testConnection, type AiSettings } from "../live/ai-providers.ts";

const PORT = 4321;
const PAGE = join(import.meta.dirname, "..", "..", "web", "index.html");
// Offline backup (no internet, no Docker): npm run demo:offline, or LASER_OFFLINE=1
const offline = process.argv.includes("--offline") || process.env.LASER_OFFLINE === "1";
const engine = offline ? new OfflineEngine() : new LiveEngine(supabasePool());
await engine.start();
if (offline) console.log("OFFLINE BACKUP MODE: playing the recordings from this computer (no cloud, no Docker).");

createServer((req, res) => {
  if (req.url === "/" || req.url === "/index.html") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(readFileSync(PAGE)); // read each time, so page edits show on refresh
  } else if (req.url === "/api/live") {
    // Server-sent events: one long-lived connection, the server pushes updates as they happen.
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
    const unsubscribe = engine.subscribe((event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
    const ping = setInterval(() => res.write(": ping\n\n"), 15000);
    req.on("close", () => { unsubscribe(); clearInterval(ping); });
  } else if (req.url === "/api/ai" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(publicAiStatus()));
  } else if (req.method === "POST" && (req.url === "/api/ai/connect" || req.url === "/api/ai/disconnect" || req.url === "/api/ai/test" || req.url === "/api/ai/retest" || req.url === "/api/ai/models" || req.url === "/api/ai/auto")) {
    // "Connect your AI". Only our own page can send this (custom header), and only from this Mac.
    if (req.headers["x-laser-demo"] !== "1") { res.writeHead(403).end("Forbidden"); return; }
    let raw = "";
    req.on("data", (c) => { raw += c; if (raw.length > 10_000) req.destroy(); });
    req.on("end", async () => {
      const reply = (code: number, body: unknown) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
      try {
        if (req.url === "/api/ai/disconnect") { saveAiSettings({ provider: "none" }); return reply(200, publicAiStatus()); } // like a wallet: nothing connected until they pick one
        if (req.url === "/api/ai/auto") { // the Auto switch: Haiku first (on) or always Sonnet (off). No AI call, free.
          const saved = loadAiSettings(), on = !!JSON.parse(raw || "{}").on;
          if (saved.provider !== "claude-login" && saved.provider !== "anthropic") return reply(400, { error: "Auto works with Claude only." });
          const keepHealth = { ...aiHealth };
          saveAiSettings({ ...saved, model: on ? "auto" : saved.provider === "anthropic" ? "claude-sonnet-5-5" : "sonnet" });
          Object.assign(aiHealth, keepHealth);
          return reply(200, publicAiStatus());
        }
        if (req.url === "/api/ai/retest") { // test the key already saved on this Mac (the page never has it)
          const saved = loadAiSettings();
          if (saved.provider === "claude-login" || saved.provider === "none") return reply(400, { error: "No key connected." });
          await testConnection(saved);
          return reply(200, { ok: true });
        }
        const b = JSON.parse(raw || "{}");
        const s: AiSettings = { provider: b.provider, key: String(b.key ?? "").trim(), model: String(b.model ?? "").trim() || undefined,
          baseUrl: String(b.baseUrl ?? "").trim() || undefined };
        if (s.provider === "claude-login") { saveAiSettings(s); return reply(200, publicAiStatus()); }
        if (!s.key) { const saved = loadAiSettings(); if (saved.provider === s.provider && saved.key) s.key = saved.key; } // same AI, new model: keep the saved key
        if (!s.key) return reply(400, { error: "Paste your key first." });
        if (req.url === "/api/ai/models") return reply(200, { models: await listModels(s) }); // read only, nothing saved
        await testConnection(s); // only save a key that works
        if (req.url === "/api/ai/test") return reply(200, { ok: true }); // test only, nothing saved
        saveAiSettings(s);
        reply(200, publicAiStatus());
      } catch (e) {
        reply(400, { error: (e as Error).message });
      }
    });
  } else if (req.method === "POST" && (req.url === "/api/report/approve" || req.url === "/api/report/unapprove")) {
    if (req.headers["x-laser-demo"] !== "1") { res.writeHead(403).end("Forbidden"); return; }
    let raw = "";
    req.on("data", (c) => { raw += c; if (raw.length > 2000) req.destroy(); });
    req.on("end", () => {
      try {
        if (!("approveReport" in engine)) throw new Error("Approving reports is not available in offline mode.");
        const { stop_id } = JSON.parse(raw || "{}");
        const out = (engine as any).approveReport(String(stop_id), req.url === "/api/report/approve");
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(out));
      } catch (e) {
        res.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({ error: (e as Error).message }));
      }
    });
  } else if (req.method === "POST" && (req.url === "/api/demo/start" || req.url === "/api/demo/reset")) {
    // Presenter buttons. Only our own page can send these: it adds a header other websites cannot.
    if (req.headers["x-laser-demo"] !== "1") { res.writeHead(403).end("Forbidden"); return; }
    const action = req.url.endsWith("start") ? engine.startDemo() : engine.resetDemo();
    action.then((demo) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(demo)); })
      .catch((e) => { res.writeHead(500).end(String((e as Error).message)); });
  } else {
    res.writeHead(404).end("Not found");
  }
}).listen(PORT, "127.0.0.1", () => {
  console.log(`Live dashboard on this computer only: http://localhost:${PORT}   (Ctrl + C to stop)`);
});
