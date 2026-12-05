# The collector box (Docker)

Three small containers that run together on a Mac, a Raspberry Pi 4/5 (64-bit OS) or a Mac mini:

| Container | What it is |
| --- | --- |
| `demo-trulaser` | TRUMPF's open-source demo server, unchanged, replaying the real TruLaser recording as a live machine |
| `demo-center` | The same, replaying the TruLaser Center recording |
| `collector` | Our collector: subscribes to both machines (read-only) and sends raw rows out to Supabase |

Later, on a real shop network, the two demo containers go away and `MACHINES` points at the shop's
TRUMPF OPC UA proxy instead.

## Safety

- **Read-only to the machines:** the collector only subscribes. It never writes or calls methods.
- **Outbound only:** no ports are opened to the Wi-Fi or the internet. The containers talk on a private
  network inside Docker, and the collector connects out to Supabase.
- **Adds only:** the collector inserts new rows into `signal_readings` and `alarm_events`. It never
  changes or deletes anything.
- **Password:** read at start from `.env` next to the project (never copied into the image, never in git).

## Commands (run in the project folder)

```bash
docker compose -f docker/compose.yml up -d --build    # start (builds the first time)
docker compose -f docker/compose.yml logs -f collector # watch it work (Ctrl+C stops watching, not the box)
docker compose -f docker/compose.yml down              # stop
```

Docker Desktop must be running on the Mac.

## How fast it plays

`playSpeedFactor="10"` in `docker/replay-*.xml` = 10x real time, for demos: one loop of the TruLaser
recording takes about 90 seconds, so each fault comes round about every minute and a half.
(`"1"` = real time: the gas fault appears about 12 minutes after start.) The live dashboard is told the
speed with `LIVE_REPLAY_SPEED` (default 10), so stop times and causes come out in machine time.
At 10x the box sends roughly 10 times more rows (about 15 MB an hour). Stop it when you are not demoing,
so the free Supabase plan does not fill up.

Rows from the box are marked by their ids starting with `live:` and carry today's date; rows loaded from
the recording files carry the original 9 March 2021 times.

## On a Raspberry Pi

Use a 64-bit OS (Raspberry Pi OS 64-bit), install Docker, copy this project folder and the `.env` file
to the Pi, then run the same `up` command. The images build for the Pi's arm64 chip automatically.
