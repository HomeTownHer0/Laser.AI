# AI run: explain the gas incident and propose an order

The AI gets two connections (MCP servers), set up in `.mcp.json` in this folder:

| Connection | What the AI can do |
| --- | --- |
| `laser-data` | Look only: overview, program runs, gas incidents, gas status and reorder math, alarms |
| `laser-orders` | Propose an order and list orders. It cannot approve, reject or change settings |

Auto-ordering is off by default, so every proposed order waits for a person.

## Steps

1. In the Claude desktop app, open the Code tab and start a new session in
   `~/Projects/laser-consumables-mvp`.
2. When it asks whether to use the MCP servers from `.mcp.json`, allow `laser-data` and `laser-orders`.
3. Paste this prompt:

   > Using the laser-data tools, explain the gas incident in the TruLaser recording the way a
   > service technician would write it up: what happened, in what order, and what it did to the
   > program. Then check the nitrogen status. If the numbers say to reorder, propose that order
   > with laser-orders, giving the reason and the numbers you used. Say clearly which data is real
   > and which is simulated. Do not recalculate the reorder math; use the numbers as given.

4. Approve (or reject) the order yourself:

   ```bash
   npm run orders
   npm run orders -- approve <order id> "Your Name"
   ```

## Switches

```bash
npm run orders -- auto off     # default: every order waits for a person
npm run orders -- auto on      # orders within the cap to an approved supplier go out by themselves
npm run orders -- cap 500      # the cap in dollars
```
