# Laser Data: "Why did the machine stop?"

Live downtime diagnosis for laser cutting machines. Machine data streams from a read-only collector into a
cloud database; when a machine stops on a fault, plain code finds the stop and its likely cause, and an AI
writes a short report a technician can act on.

**Status:** working demo. Machine data comes from two real recordings that ship with TRUMPF's open-source
OPC UA demo server, replayed as live machines. Not affiliated with or endorsed by TRUMPF.

## What it looks like

![The demo page: both machines stopped, each with a report](docs/images/demo-page.png)

Both machines have stopped, and each one has a report that says what happened, the likely cause and where to look first.

![The "Why it stopped" window for the TruLaser Center](docs/images/why-it-stopped.png)

Click **4 errors led to this** on a report to see the facts behind it, what they point to and what to look at first.

These screenshots are from the demo, which replays real recorded data from two TRUMPF machines.

## How it fits together

```
Docker box:  2 replayed machines (TRUMPF demo server, unchanged) --read-only--> collector
                                                                                 | adds rows only
Supabase (cloud database, locked to the public)  <-------------------------------+
      |
This Mac:  page server (localhost): live event feed, stop finder, AI report --> http://localhost:4321
```

- **Collector** (`src/collector-box/`): subscribes to the machines, never writes to them, and adds raw rows
  to Supabase with its own add-only login.
- **Stop finder** (`src/stop-rules.ts`): every stop, who/what stopped it, the likely cause, time down.
  Plain code, same rules for recorded and live data.
- **AI report** (`src/live/`): the events around a fault go to the AI, which writes the report: what
  happened, the facts of the case, the likely cause, what to check. The AI has no tools; it only answers.
  "Connect your AI" on the page lets a shop use its own Claude, ChatGPT, Gemini or other AI key.
- **Page** (`web/index.html`): Start demo / Reset, two machines side by side, approved reports, offline backup.

## Run the demo (Mac)

Needs Node.js 22.13+, Docker Desktop, and once: `npm install`, `npm run setup:supabase` (database password),
`npm run setup:collector-login` (collector's own login), `npm run ai:login` (sign Claude Code in), and
optionally Supabase's certificate saved as `data/supabase-ca.crt` (so the database's identity is checked).

```bash
npm run demo          # pre-flight check, then opens http://localhost:4321 on "Ready"
npm run demo:stop     # stop everything
npm run demo:offline  # backup with no internet: plays from this Mac
```

## Connect your AI

The AI writes the report when a machine stops. You pick which AI, and it runs on your own account.

![The Connect panel, with Claude login, Claude API key and the other AIs](docs/images/connect-your-ai.png)

1. Start the demo and click the AI button at the top of the page. It says **Connect AI**, or the name of the AI
   you're using now. If one is already connected, click **Switch AI**.
2. Pick your AI. **Claude login** uses the Claude plan you're signed in to on this Mac, so there's no key to paste.
   For ChatGPT, Gemini, Grok and the others, click **View more AIs**.
3. If your AI needs a key, paste it in. The page tells you where to get one. **Other AI** also needs its web address
   and model name.
4. Click **Connect**. It tests the key first, and nothing is saved if the key doesn't work.

Your key is saved only on this Mac, and the page only ever shows the last 4 characters. To stop using an AI, click
**Disconnect**.

## Rules

- Read-only to machines, always.
- No keys or passwords in git: `.env`, `docker/collector.env`, `data/ai-settings.json` stay on this Mac.
- The cloud database is locked to the public; the page reads it through this Mac's server only.

## Credits

`vendor/OpcUaMachineTools` is TRUMPF's MIT-licensed repository
([source](https://github.com/TRUMPF-IoT/OpcUaMachineTools)). Only the parts this project uses are included (the demo
server and its two recordings), unchanged, with TRUMPF's license file.
