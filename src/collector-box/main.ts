// The collector box (runs in Docker, on a Raspberry Pi, Mac mini or any computer).
//
// For each machine it:
//   * connects to the machine's OPC UA server (TRUMPF demo server now, the shop's OPC UA proxy later),
//   * SUBSCRIBES to signals and alarm messages. Read-only: no writes, no method calls to the machine,
//   * sends what it hears OUT to the online logbook (Supabase): raw rows only, into
//     signal_readings and alarm_events. It never deletes or changes anything there.
//
// Settings come from environment variables (see docker/compose.yml):
//   MACHINES   = "trulaser=opc.tcp://demo-trulaser:50000,trulaser-center=opc.tcp://demo-center:50000"
//   SUPABASE_DB_*  = the online logbook connection (from .env, never in git)
import {
  OPCUAClient, MessageSecurityMode, SecurityPolicy, ClientSubscription, ClientMonitoredItem,
  AttributeIds, TimestampsToReturn, constructEventFilter, type DataValue, type Variant,
} from "node-opcua-client";
import pg from "pg";
import { SIGNALS } from "../signals.ts";

const TRUMPF_NS = "http://trumpf.com/TRUMPF-Interfaces/";
const MESSAGES_NODE = "179";
const FLUSH_EVERY_MS = 500; // small, frequent sends keep the live page flowing

const machines = (process.env.MACHINES ?? "")
  .split(",").map((s) => s.trim()).filter(Boolean)
  .map((s) => { const [id, url] = s.split("="); return { id: id.trim(), url: url.trim() }; });
if (machines.length === 0) throw new Error("Set MACHINES, e.g. trulaser=opc.tcp://host:50000");

const pool = new pg.Pool({
  host: process.env.SUPABASE_DB_HOST, port: Number(process.env.SUPABASE_DB_PORT ?? 5432),
  user: process.env.SUPABASE_DB_USER, database: process.env.SUPABASE_DB_NAME ?? "postgres",
  password: process.env.SUPABASE_DB_PASSWORD, max: 2,
  // With Supabase's certificate authority provided (SUPABASE_CA_B64), the server certificate is checked too.
  ssl: process.env.SUPABASE_CA_B64
    ? { ca: Buffer.from(process.env.SUPABASE_CA_B64, "base64").toString("utf8"), rejectUnauthorized: true, servername: process.env.SUPABASE_DB_HOST }
    : { rejectUnauthorized: false },
});

pool.on("error", (e) => console.error(`database connection dropped (will reconnect): ${e.message}`));

// ---------- buffer: rows wait here until they are safely online ----------
type Reading = [string, string, string, string, number | null, string | null, string];
type Alarm = [string, string, string, string, string | null, string, number | null, number, string | null, string | null, string];
const readings: Reading[] = [];
const alarms: Alarm[] = [];
let sent = { readings: 0, alarms: 0 };

async function flush() {
  if (readings.length === 0 && alarms.length === 0) return;
  const r = readings.splice(0, 200);
  const a = alarms.splice(0, 100);
  try {
    if (r.length) {
      const v: unknown[] = [];
      const tuples = r.map((row) => `(${row.map((x) => { v.push(x); return `$${v.length}`; }).join(",")}, 0)`);
      await pool.query(`INSERT INTO signal_readings (reading_id, machine_id, node_id, source_time, value_number, value_text, value_json, is_simulated)
                        VALUES ${tuples.join(",")} ON CONFLICT (reading_id) DO NOTHING`, v);
    }
    if (a.length) {
      const v: unknown[] = [];
      const tuples = a.map((row) => `(${row.map((x) => { v.push(x); return `$${v.length}`; }).join(",")}, 0)`);
      await pool.query(`INSERT INTO alarm_events (event_id, machine_id, occurred_at, alarm_identifier, alarm_number, level, severity,
                          is_active, message, source_component, raw_json, is_simulated)
                        VALUES ${tuples.join(",")} ON CONFLICT (event_id) DO NOTHING`, v);
    }
    sent.readings += r.length;
    sent.alarms += a.length;
  } catch (e) {
    // Network or database hiccup: put the rows back and try again next round. Nothing is lost.
    readings.unshift(...r);
    alarms.unshift(...a);
    console.error(`Could not reach the online logbook (${(e as Error).message}). Will retry.`);
  }
}
setInterval(flush, FLUSH_EVERY_MS);
setInterval(() => console.log(`Sent so far: ${sent.readings} readings, ${sent.alarms} alarms. Waiting: ${readings.length + alarms.length}.`), 60_000);

// ---------- one OPC UA connection per machine ----------
async function collect(machineId: string, url: string) {
  // Make sure the machine and signal names exist online (adds only; never overwrites).
  await pool.query(`INSERT INTO machines (machine_id, display_name, data_source) VALUES ($1, $1, $2) ON CONFLICT (machine_id) DO NOTHING`,
    [machineId, `live:${url}`]);
  for (const [nodeId, info] of Object.entries(SIGNALS)) {
    await pool.query(`INSERT INTO signals (node_id, signal_path, data_type) VALUES ($1, $2, $3) ON CONFLICT (node_id) DO NOTHING`,
      [nodeId, info.path, info.dataType]);
  }

  const client = OPCUAClient.create({
    applicationName: "laser-data-collector",
    endpointMustExist: false,
    // Demo server: open endpoint. A real TRUMPF proxy needs Basic256Sha256 + SignAndEncrypt (later step).
    securityMode: MessageSecurityMode.None,
    securityPolicy: SecurityPolicy.None,
    connectionStrategy: { maxRetry: -1, initialDelay: 2000, maxDelay: 30000 }, // keep retrying forever
  });
  await client.connect(url);
  const session = await client.createSession();
  const ns = ((await session.readNamespaceArray()) as string[]).indexOf(TRUMPF_NS);
  if (ns < 0) throw new Error(`TRUMPF namespace not found on ${url}`);
  console.log(`${machineId}: connected to ${url} (read-only subscription)`);

  const sub = ClientSubscription.create(session, {
    requestedPublishingInterval: 500, requestedLifetimeCount: 100, requestedMaxKeepAliveCount: 10,
    maxNotificationsPerPublish: 500, publishingEnabled: true, priority: 10,
  });
  sub.on("error", (e) => console.error(`${machineId}: subscription error`, e));

  let seq = 0;
  for (const nodeId of Object.keys(SIGNALS)) {
    const item = ClientMonitoredItem.create(
      sub,
      { nodeId: `ns=${ns};s=${nodeId}`, attributeId: AttributeIds.Value },
      { samplingInterval: 250, discardOldest: true, queueSize: 50 },
      TimestampsToReturn.Both,
    );
    item.on("err", () => { /* signal not offered by this machine: skip quietly */ });
    item.on("changed", (dv: DataValue) => {
      if (!dv.statusCode.isGood()) return; // "waiting for initial data" etc.
      const ts = (dv.sourceTimestamp ?? new Date()).toISOString();
      const raw = dv.value.value;
      const v = raw && typeof raw === "object" && "toJSON" in raw ? (raw as any).toJSON() : raw;
      const asNumber = typeof v === "number" ? v : typeof v === "boolean" ? (v ? 1 : 0) : null;
      const asText = typeof v === "string" ? v : null;
      readings.push([`live:${machineId}:${ts}:${nodeId}:${seq++}`, machineId, nodeId, ts, asNumber, asText, JSON.stringify(v ?? null)]);
    });
  }

  // Alarm messages arrive as events on the Messages node.
  const fields = ["EventId", "ConditionName", "SourceName", "Message", "Retain", "ActiveState.Id", "Severity", "Time", `${ns}:AlarmIdentifier`];
  const events = ClientMonitoredItem.create(
    sub,
    { nodeId: `ns=${ns};s=${MESSAGES_NODE}`, attributeId: AttributeIds.EventNotifier },
    { queueSize: 500, filter: constructEventFilter(fields), discardOldest: false },
  );
  events.on("changed", (values: unknown) => {
    const f = Object.fromEntries(fields.map((name, i) => [name.replace(/^\d+:/, ""), (values as Variant[])[i]?.value]));
    const eventId = f.EventId ? Buffer.from(f.EventId).toString("hex") : `${Date.now()}-${seq++}`;
    const identifier = String(f.AlarmIdentifier ?? "unknown");
    const time = f.Time ? new Date(f.Time).toISOString() : new Date().toISOString();
    alarms.push([
      `live:${machineId}:${eventId}`, machineId, time, identifier, identifier.split(".").pop() ?? null,
      String(f.ConditionName ?? "Unknown"), typeof f.Severity === "number" ? f.Severity : null,
      f["ActiveState.Id"] === true ? 1 : 0, f.Message?.text ?? null, f.SourceName ?? null,
      JSON.stringify({ ...f, EventId: eventId }),
    ]);
  });

  process.on("SIGTERM", async () => {
    await flush();
    await sub.terminate().catch(() => {});
    await session.close().catch(() => {});
    await client.disconnect().catch(() => {});
    process.exit(0);
  });
}

for (const m of machines) {
  // Each machine on its own: if one is unreachable, the other keeps collecting.
  (async function start() {
    try { await collect(m.id, m.url); }
    catch (e) { console.error(`${m.id}: ${(e as Error).message}. Retrying in 10 s.`); setTimeout(start, 10_000); }
  })();
}
