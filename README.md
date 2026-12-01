# Laser Consumables MVP

An agent that watches laser machine data, estimates when consumables (protective glass, nozzles) will run out, and places a capped, approved reorder.

**Status:** Early build. All machine data is simulated. Not affiliated with or endorsed by TRUMPF.

## How it fits together

```
TRUMPF MachineDemoServer (simulated machine, OPC UA)
        |  read-only
Collector  -> records beam-on time and machine messages into a local database
        |
MCP server -> read-only tools: consumable status, order history
        |
Agent      -> spending cap, supplier allowlist, human approval above the cap
        |
Supplier   -> mock supplier; payment by normal rail or USDC on Solana devnet
```

## Folder layout

| Path | Contents |
| --- | --- |
| `vendor/OpcUaMachineTools/` | TRUMPF's open-source OPC UA examples (MIT), unchanged |
| `docs/` | Design notes and setup guides |
| `collector/` | To be built: OPC UA client that records machine data |
| `mcp-server/` | To be built: read-only MCP tools |
| `agent/` | To be built: reorder agent and spending checks |
| `supplier/` | To be built: mock supplier and payment |
| `data/sim/` | Simulated order history and stock |

## Run the simulated machine (macOS)

Requires Python 3.12 or newer.

```bash
brew install python@3.12
cd ~/Projects/laser-consumables-mvp
python3.12 -m venv .venv-mac
.venv-mac/bin/pip install "asyncua>=2.0.1"
cd vendor/OpcUaMachineTools/MachineDemoServer/Python
../../../../.venv-mac/bin/python PythonMachineDemoServer.py
```

The server listens at `opc.tcp://127.0.0.1:50000` and replays a recorded machine session in a loop (20x speed, set in `ReplayConfiguration.xml`). Browse it with the free UaExpert client from Unified Automation.

Key signals (namespace `http://trumpf.com/TRUMPF-Interfaces/`):

| Node ID | Signal | Notes |
| --- | --- | --- |
| `59` | NetBeamOnTime | Beam-on time of the current or last program; resets each program, so the collector must add it up |
| `179` | Messages | Machine alarm and message events; match by AlarmIdentifier, not text |
| `35.Running` | Program running | Also `35.Stopped`, `35.Aborted`, `35.Ended` |
| `43.NetRunTime` | Net run time | Also gross run time and net processing time |

## Differences from a real machine

- A real shop connects through TRUMPF's OPC UA Proxy with a licensed OPC UA option per machine.
- The real proxy offers only the secure Basic256Sha256 endpoint and checks client certificates; the demo server also has an open endpoint and accepts any certificate. This project connects securely.
- Available signals depend on the machine and its licensed interface packages.

## Rules

- Read-only: nothing in this project writes to a machine.
- No keys, wallet files or real shop data in the repo.
- Devnet only for any blockchain payment.

## Credits

`vendor/OpcUaMachineTools` is TRUMPF's MIT-licensed repository ([source](https://github.com/TRUMPF-IoT/OpcUaMachineTools)), included unchanged.
