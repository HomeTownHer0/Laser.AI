# Laser Data: "Why did the machine stop?"

Live diagnosis for TRUMPF laser cutting machines. Machine data streams from a read-only collector into a
cloud database; when a machine stops on a fault, plain code finds the stop and its likely cause, and an AI
writes a short report an operator, maintenance or service engineer can act on.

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

## Try it (no accounts needed)

This plays the demo from your own computer. Mac only for now.

1. Install [Node.js](https://nodejs.org) 22.13 or newer.
2. Open Terminal and download this project:

   ```bash
   git clone https://github.com/HomeTownHer0/laser-data.git
   cd laser-data
   ```

   No `git`? On GitHub, click **Code**, then **Download ZIP**. Unzip it, type `cd ` in Terminal (with a space after
   it), drag the folder into the window and press Enter.
3. Install what it needs:

   ```bash
   npm install
   ```

4. Start it:

   ```bash
   npm run demo:offline
   ```

   The page opens at http://localhost:4321.
5. Click **Start demo**. Both machines stop within about 40 seconds. Without an AI, you see the basic cause of each
   stop. With an AI, you get the full report. See [Connect your AI](#connect-your-ai).
6. When you're done:

   ```bash
   npm run demo:stop
   ```

## Run it with your own database

Same demo, but the machine data goes through a collector and your own cloud database first. Do the steps above, then:

1. Install [Docker Desktop](https://www.docker.com/products/docker-desktop/) and open it.
2. Make a free account at [supabase.com](https://supabase.com) and create a new, empty project. Save the database
   password it gives you.
3. In your project, click **Connect** at the top, choose **Session pooler** and copy the connection string.
4. Connect it. This asks for the string and the password, then builds the tables for you:

   ```bash
   npm run setup:supabase
   ```

5. Start it. The first time takes a few minutes:

   ```bash
   npm run demo
   ```

6. Click **Start demo**. When you're done, run `npm run demo:stop`.

**If something goes wrong**, the start command says what the problem is and how to fix it. Free Supabase projects pause
when nobody uses them for a while. If that happens, open your project on supabase.com and restore it.

**Using an AI to set this up?** It can run every step except the ones that need you: making the accounts, and typing
the database password in step 4.

## Connect your AI

The AI writes the report when a machine stops. You pick which AI, and it runs on your own account.

![The Connect panel, with Claude login, Claude API key and the other AIs](docs/images/connect-your-ai.png)

1. Start the demo and click the AI button at the top of the page. It says **Connect AI**, or the name of the AI
   you're using now.
2. Pick your AI. **Claude login** uses your Claude plan, so there's no key to paste. It needs
   [Claude Code](https://code.claude.com/docs/en/setup) on your Mac: install it, then run `npm run ai:login` once.
   For ChatGPT, Gemini, Grok and the others, click **View more AIs**.
3. If your AI needs a key, paste it in. The page tells you where to get one.
4. Click **Connect**.

Your key is saved only on this Mac, and the page only ever shows the last 4 characters. To stop using an AI, click
**Disconnect**.

## Rules

- Read-only to machines, always.
- No keys or passwords in this repo.
- The cloud database is locked to the public; the page reads it through this Mac's server only.

## Credits

`vendor/OpcUaMachineTools` is TRUMPF's MIT-licensed repository
([source](https://github.com/TRUMPF-IoT/OpcUaMachineTools)). Only the parts this project uses are included (the demo
server and its two recordings), unchanged, with TRUMPF's license file.

## Disclaimer

This is for demo purposes only. The real live version is coming soon.
