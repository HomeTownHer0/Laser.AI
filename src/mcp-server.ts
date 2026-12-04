// Step 3c: the AI's read-only window into our data (an MCP server).
//
// An AI app (Claude Desktop, Claude Code, ...) starts this program and asks it questions
// through "tools". Every tool here only LOOKS at the database:
//   * the database is opened read-only, so a write is refused by SQLite itself;
//   * there is no tool that writes, orders, or talks to the machine.
// Ordering comes in a later step, behind a person's approval.
//
// Run by an AI app, not by hand. To test it:  npm run mcp:test
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { openDbReadOnly } from "./db.ts";
import { computeGasStatus } from "./gas-status.ts";
import { GAS_ALARMS } from "./gas-alarms.ts";

const db = openDbReadOnly();
const server = new McpServer({ name: "laser-data", version: "0.1.0" });

// Every answer is JSON text, and says what is real and what is simulated.
const answer = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });
const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

server.registerTool(
  "get_overview",
  {
    title: "Overview",
    description:
      "Start here. Lists the machines, how much data there is, and which data is REAL (from the machine) or SIMULATED (made up for the demo).",
    inputSchema: {},
    annotations: readOnly,
  },
  async () => {
    const machines = db.prepare("SELECT * FROM machines").all();
    const count = (t: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as any).n;
    return answer({
      machines,
      counts: {
        signal_readings: count("signal_readings"),
        alarm_events: count("alarm_events"),
        program_runs: count("program_runs"),
        gas_incidents: count("gas_incidents"),
        parts: count("parts"),
      },
      real_data: "Signal readings, alarms, program runs and gas incidents come from a real TRUMPF TruLaser recording (9 March 2021, about 14.5 minutes), replayed by TRUMPF's open-source demo server.",
      simulated_data: "Suppliers, parts, prices, part life, delivery times, stock on the shelf and machine hours per day are SIMULATED.",
      times: "All times are UTC.",
      access: "Read-only. Nothing here can change the database, place an order, or touch the machine.",
    });
  },
);

server.registerTool(
  "list_program_runs",
  {
    title: "Program runs",
    description:
      "Every time a part program was started: name, start/end time (UTC), how it ended (Ended / Aborted, stopped by Operator or Malfunction), run time, beam-on seconds, sheet. Built by our code from the raw machine signals.",
    inputSchema: {},
    annotations: readOnly,
  },
  async () => answer(db.prepare("SELECT * FROM program_runs ORDER BY machine_id, started_at").all()),
);

server.registerTool(
  "list_gas_incidents",
  {
    title: "Gas incidents",
    description:
      "Gas pressure incidents: from the first gas alarm on until all gas alarms are off. Shows which gases, which TRUMPF alarm numbers, the program it hit and whether that program was stopped.",
    inputSchema: {},
    annotations: readOnly,
  },
  async () => {
    const rows = db.prepare("SELECT * FROM gas_incidents ORDER BY machine_id, started_at").all() as any[];
    return answer(
      rows.map((r) => ({
        ...r,
        alarms: String(r.alarm_numbers).split(", ").map((n) => ({ alarm_number: n, ...GAS_ALARMS[n] })),
      })),
    );
  },
);

server.registerTool(
  "get_gas_status",
  {
    title: "Gas status and reorder math",
    description:
      "Nitrogen stock, use per day, reorder point and suggested order, computed in plain code with every input shown. Use these numbers as they are; do not recalculate them. Also gives the latest gas incident.",
    inputSchema: {},
    annotations: readOnly,
  },
  async () => answer(computeGasStatus(db)),
);

server.registerTool(
  "list_alarms",
  {
    title: "Alarms and messages",
    description:
      "Raw alarms, warnings and messages from the machine control, in time order. Optionally only gas alarms, or one TRUMPF alarm number. Texts can be English or German.",
    inputSchema: {
      gas_only: z.boolean().optional().describe("Only the gas pressure alarms"),
      alarm_number: z.string().optional().describe("One TRUMPF alarm number, e.g. 7190021"),
      limit: z.number().int().min(1).max(200).optional().describe("Most rows to return (default 50)"),
    },
    annotations: readOnly,
  },
  async ({ gas_only, alarm_number, limit }) => {
    const where: string[] = [];
    const args: string[] = [];
    if (gas_only) {
      const nums = Object.keys(GAS_ALARMS);
      where.push(`alarm_number IN (${nums.map(() => "?").join(", ")})`);
      args.push(...nums);
    }
    if (alarm_number) {
      where.push("alarm_number = ?");
      args.push(alarm_number);
    }
    const rows = db.prepare(`
      SELECT occurred_at, alarm_number, alarm_identifier, level, is_active, message, source_component, is_simulated
      FROM alarm_events ${where.length ? "WHERE " + where.join(" AND ") : ""}
      ORDER BY occurred_at LIMIT ${limit ?? 50}`).all(...args);
    return answer(rows);
  },
);

await server.connect(new StdioServerTransport());
