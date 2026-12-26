# Laser.AI: "Troubleshooting Assistant"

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
Computer:  page server (localhost): live event feed, stop finder, AI report --> http://localhost:4321
```

- **Collector** (`src/collector-box/`): subscribes to the machines, never writes to them, and adds raw rows
  to Supabase with its own add-only login.
- **Stop finder** (`src/stop-rules.ts`): every stop, who/what stopped it, the likely cause, time down.
  Plain code, same rules for recorded and live data.
- **AI report** (`src/live/`): the events around a fault go to the AI, which writes the report: what
  happened, the facts of the case, the likely cause, what to check. The AI has no tools; it only answers.
  A shop can connect its own Claude, ChatGPT, Gemini or other AI.
- **Page** (`web/index.html`): Start demo / Reset, two machines side by side, approved reports, offline backup.

## Try it (no accounts needed)

The quickest way to see it. The demo runs entirely on one computer, with the two machine recordings built in.
Follow the steps for [Mac](#on-a-mac) or [Windows](#on-windows).

### On a Mac

1. Install [Node.js](https://nodejs.org) 22.13 or newer.
2. Open Terminal: press Command + Space, type `Terminal` and press Enter.
3. Download this project:

   ```bash
   git clone https://github.com/HomeTownHer0/Laser.AI.git
   cd Laser.AI
   ```

   No `git`? On GitHub, click **Code**, then **Download ZIP**. Unzip it, type `cd ` in Terminal (with a space after
   it), drag the folder into the window and press Enter.
4. Install what it needs:

   ```bash
   npm install
   ```

5. Start it. The page opens at http://localhost:4321:

   ```bash
   npm run demo:offline
   ```

6. To stop it:

   ```bash
   npm run demo:stop
   ```

### On Windows

These steps have not been tested on a Windows PC yet. The `npm run demo` commands are for Mac only, so Windows uses
two other commands.

1. Install [Node.js](https://nodejs.org) 22.13 or newer.
2. On GitHub, click **Code**, then **Download ZIP**. Right-click the downloaded file and choose **Extract All**.
3. Open Command Prompt: press the Windows key, type `cmd` and press Enter. Use Command Prompt, not PowerShell.
4. Type `cd /d ` (with a space after it), drag the folder that has `package.json` in it into the window and press Enter.
5. Install what it needs:

   ```bat
   npm install
   ```

6. Load the two machine recordings. This is needed only the first time:

   ```bat
   npm run db:load
   ```

7. Start it, then open http://localhost:4321 in a browser. Keep the Command Prompt window open:

   ```bat
   npm run web -- --offline
   ```

8. To stop it, press Ctrl + C in the Command Prompt window.

### Using the demo

Click **Start demo**. Both machines stop within about 40 seconds. Without an AI, the page shows the basic cause of each
stop. With an AI, it shows the full report. See [Connect an AI](#connect-an-ai).

## Run it with a cloud database

This is the full setup, and it works on a Mac only for now. The machine data goes through a collector and a Supabase cloud database before it reaches the
page. Each person who runs it uses their own free Supabase project. Do steps 1 to 4 for Mac above, then:

1. Install [Docker Desktop](https://www.docker.com/products/docker-desktop/) and open it.
2. Make a free account at [supabase.com](https://supabase.com) and create a new, empty project. Save the
   database password.
3. In the Supabase project, click **Connect** at the top, choose **Session pooler** and copy the connection string.
4. Connect the demo to that project. This asks for the string and the password, then builds the tables:

   ```bash
   npm run setup:supabase
   ```

5. Start it. The first time takes a few minutes:

   ```bash
   npm run demo
   ```

6. Click **Start demo**. To stop it, run `npm run demo:stop`.

**If something goes wrong**, the start command says what the problem is and how to fix it. Free Supabase projects pause
when nobody uses them for a while. If that happens, open the project on supabase.com and restore it.

**Setting this up with an AI assistant?** It can run every step except two that need a person: making the Supabase
account, and typing the database password in step 4.

## Connect an AI

The AI writes the report when a machine stops. Whoever runs the demo picks the AI, and it runs on their own account.

![The Connect panel, with Claude login, Claude API key and the other AIs](docs/images/connect-your-ai.png)

1. Start the demo and click the AI button at the top of the page. It says **Connect AI**, or the name of the AI
   in use now.
2. Pick an AI. **Claude login** uses an existing Claude plan, so there's no key to paste. It needs
   [Claude Code](https://code.claude.com/docs/en/setup): install it, then run `npm run ai:login` once. On Windows, use an AI key instead.
   For ChatGPT, Gemini, Grok and the others, click **View more AIs**.
3. If the AI needs a key, paste it in. The page tells you where to get one.
4. Click **Connect**.

The key is saved only on the computer running the demo, and the page only ever shows its last 4
characters. To stop using an AI, click **Disconnect**.

## Rules

- Read-only to machines, always.
- No keys or passwords in this repo.
- The cloud database is locked to the public; the page reads it only through the demo's own server.

## Credits

`vendor/OpcUaMachineTools` is TRUMPF's MIT-licensed repository
([source](https://github.com/TRUMPF-IoT/OpcUaMachineTools)). Only the parts this project uses are included (the demo
server and its two recordings), unchanged, with TRUMPF's license file.

## Disclaimer

This is for demo purposes only. The real live version is coming soon.
