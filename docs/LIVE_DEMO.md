# Live demo: "Why did the machine stop?"

```
Docker box (2 machines + collector) → Supabase → live engine on this Mac → page at http://localhost:4321
                                                    ├─ live event feed (plain English)
                                                    ├─ stop finder (same rules as `npm run stops`)
                                                    └─ on a FAULT: AI investigation, saved in Supabase
```

## One-time setup

1. Docker Desktop installed and running.
2. `.env` has the Supabase password (`npm run setup:supabase`).
3. Sign Claude Code in with your Claude account, so the AI can investigate without an API key:
   ```bash
   npm run ai:login
   ```
   Follow the sign-in in the browser, then type `/exit`.

## Run the demo (from the project folder)

The easy way:

1. `npm run demo` (checks everything, then opens the page on "Ready")
2. On the page press **Start demo**. Both machines replay from the beginning at 25x. The faults come in
   about 40 seconds; the AI reports appear about 10 seconds later. Then the machines pause and the
   reports stay on screen, with the events that led to each fault highlighted in the feed.
3. Press **Reset** to clear everything and get back to Ready. Nothing loops by itself.

If the internet is down, `npm run demo` switches to the **offline backup** by itself (or force it with
`npm run demo:offline`): the recordings play from this Mac, and if the AI can't be reached the page shows
the last AI report saved on this Mac for that fault, marked as saved.

One command each:

```bash
npm run demo        # checks everything, clears old live data, starts box + page, opens the browser
npm run demo:stop   # stops the page and the box
```

`npm run demo` checks Node.js, the Supabase password and connection, Docker Desktop (starts it if needed),
the AI sign-in, and port 4321, and prints a plain fix if anything is wrong.

Or step by step:

```bash
npm run box:up      # start the two machines + collector (10x speed)
npm run web         # start the live page, then open http://localhost:4321
```

Within about a minute the TruLaser hits the gas fault and the TruLaser Center hits the Z-axis fault.
The status turns red ("Machine stopped · not cutting"), the AI card shows "Investigating…", then the
AI's write-up. The recordings loop, so it happens again about every 90 seconds. A fault that repeats
within 15 minutes reuses the last investigation instead of asking the AI again.

Stop afterwards:

```bash
npm run box:down    # stop the machines + collector (saves Supabase space)
```
Then Ctrl + C in the window running `npm run web`.

## Choosing the AI (in `.env`)

| `AI_ANALYZER` | What it uses |
| --- | --- |
| `claude-code` (default) | Claude Code on this Mac with your Claude login (subscription). No API key. |
| `anthropic-api` | The Claude API with `ANTHROPIC_API_KEY` (pay as you go). Model: `ANTHROPIC_MODEL`. |
| `off` | No AI; the page shows the plain-code cause only. |

The AI gets only text: the events in the two minutes (machine time) before the stop. It has no tools:
it cannot run commands, read files, browse, or write anything. Our server stores its answer in the
`investigations` table, together with the exact events it was given, so every answer can be checked.

If the AI is not set up, the page says so and shows the plain-code cause instead.
