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

const PORT = 4321;
const PAGE = join(import.meta.dirname, "..", "..", "web", "index.html");
const engine = new LiveEngine(supabasePool());
await engine.start();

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
  } else {
    res.writeHead(404).end("Not found");
  }
}).listen(PORT, "127.0.0.1", () => {
  console.log(`Live dashboard on this Mac only: http://localhost:${PORT}   (Ctrl + C to stop)`);
});
