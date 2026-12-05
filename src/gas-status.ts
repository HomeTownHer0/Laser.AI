// Step 3b: the gas math, in plain code (not the AI), so every number can be checked by hand.
// Run it with:  npm run gas-status
//
// What it works out for each gas part on the shelf:
//   1. Beam-on share     = beam-on seconds / seconds of data          (REAL, from the recording)
//   2. Beam-on per day   = beam-on share x machine hours per day      (assumption, SIMULATED)
//   3. Use per day       = beam-on per day / life of one unit          (life is SIMULATED)
//   4. Reorder point     = use per day x delivery days + minimum spare
//   5. Reorder?          = yes when on shelf <= reorder point
//   6. Suggested order   = smallest whole number that puts the shelf back above the reorder point
// It also reports the latest gas incident (REAL), which is a reason to check the supply now.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { openDb } from "./db.ts";

const SIM_FILE = join(import.meta.dirname, "..", "data", "sim", "stockroom.json");

export interface GasPartStatus {
  part_id: string;
  name: string;
  unit: string;
  supplier_id: string;
  supplier_approved: boolean;
  unit_price_usd: number;
  on_hand: number;
  life_beam_on_hours: number;
  lead_time_days: number;
  safety_stock: number;
  units_used_per_day: number;
  reorder_point: number;
  days_of_stock: number;
  needs_reorder: boolean;
  suggested_quantity: number;
  suggested_total_usd: number;
  is_simulated: true;
}

export interface GasStatus {
  machine_id: string;
  data_seconds: number;          // REAL: length of the recorded data
  beam_on_seconds: number;       // REAL: from program_runs
  beam_on_share: number;         // REAL: beam_on_seconds / data_seconds
  machine_hours_per_day: number; // SIMULATED assumption
  beam_on_hours_per_day: number; // estimate = share x hours per day
  latest_incident: null | {
    started_at: string;
    ended_at: string | null;
    gases: string;
    alarm_numbers: string;
    program_name: string | null;
    program_stopped: boolean;
    seconds_to_program_stop: number | null;
    is_simulated: boolean;
  };
  parts: GasPartStatus[];
  notes: string[];
}

const round = (n: number, places = 3) => Math.round(n * 10 ** places) / 10 ** places;

export function computeGasStatus(db: DatabaseSync, machineId?: string): GasStatus {
  const machine = machineId ?? (db.prepare("SELECT machine_id FROM machines ORDER BY machine_id LIMIT 1").get() as any)?.machine_id;
  if (!machine) throw new Error("No machine in the database. Run `npm run db:load` first.");

  const assumptions = JSON.parse(readFileSync(SIM_FILE, "utf8")).assumptions;
  const hoursPerDay: number = assumptions.machine_hours_per_day;

  // 1-2. Beam-on share from the real data.
  const span = db.prepare(`
    SELECT MIN(t) AS first, MAX(t) AS last FROM (
      SELECT source_time AS t FROM signal_readings WHERE machine_id = ?
      UNION ALL SELECT occurred_at FROM alarm_events WHERE machine_id = ?)`).get(machine, machine) as any;
  const dataSeconds = (new Date(span.last).getTime() - new Date(span.first).getTime()) / 1000;
  const beamOn = (db.prepare("SELECT COALESCE(SUM(beam_on_seconds), 0) AS s FROM program_runs WHERE machine_id = ?").get(machine) as any).s as number;
  const share = dataSeconds > 0 ? beamOn / dataSeconds : 0;
  const beamHoursPerDay = share * hoursPerDay;

  // 3-6. Per gas part.
  const rows = db.prepare(`
    SELECT p.*, s.on_hand, sup.is_approved
    FROM parts p JOIN stock s ON s.part_id = p.part_id JOIN suppliers sup ON sup.supplier_id = p.supplier_id
    WHERE p.category = 'gas' ORDER BY p.part_id`).all() as any[];
  const parts: GasPartStatus[] = rows.map((p) => gasPartStatus(p, beamHoursPerDay));

  const inc = db.prepare("SELECT * FROM gas_incidents WHERE machine_id = ? ORDER BY started_at DESC LIMIT 1").get(machine) as any;
  const notes = GAS_NOTES;
  return {
    machine_id: machine,
    data_seconds: dataSeconds,
    beam_on_seconds: beamOn,
    beam_on_share: round(share, 4),
    machine_hours_per_day: hoursPerDay,
    beam_on_hours_per_day: round(beamHoursPerDay, 2),
    latest_incident: inc
      ? {
          started_at: inc.started_at, ended_at: inc.ended_at, gases: inc.gases, alarm_numbers: inc.alarm_numbers,
          program_name: inc.program_name, program_stopped: inc.program_stopped === 1,
          seconds_to_program_stop: inc.seconds_to_program_stop, is_simulated: inc.is_simulated === 1,
        }
      : null,
    parts,
    notes,
  };
}

export const GAS_NOTES = [
  "Stock, prices, part life, delivery times and machine hours per day are SIMULATED.",
  "Beam-on time and gas incidents are REAL, from the TRUMPF TruLaser recording (9 Mar 2021, about 14.5 minutes).",
  "Compressed air comes from the shop compressor: it is checked, not ordered.",
];

export function machineHoursPerDay(): number {
  return JSON.parse(readFileSync(SIM_FILE, "utf8")).assumptions.machine_hours_per_day;
}

// Steps 3-6 for one part. Pure math, no database: used by the command line and the web page alike.
export function gasPartStatus(p: any, beamHoursPerDay: number): GasPartStatus {
  {
    const usePerDay = beamHoursPerDay / p.life_beam_on_hours;
    const reorderPoint = usePerDay * p.lead_time_days + p.safety_stock;
    const needs = p.on_hand <= reorderPoint;
    const qty = needs ? Math.floor(reorderPoint - p.on_hand) + 1 : 0;
    return {
      part_id: p.part_id, name: p.name, unit: p.unit, supplier_id: p.supplier_id,
      supplier_approved: p.is_approved === 1, unit_price_usd: p.unit_price_usd, on_hand: p.on_hand,
      life_beam_on_hours: p.life_beam_on_hours, lead_time_days: p.lead_time_days, safety_stock: p.safety_stock,
      units_used_per_day: round(usePerDay, 4),
      reorder_point: round(reorderPoint),
      days_of_stock: usePerDay > 0 ? round(p.on_hand / usePerDay, 1) : Infinity,
      needs_reorder: needs,
      suggested_quantity: qty,
      suggested_total_usd: qty * p.unit_price_usd,
      is_simulated: true,
    };
  }
}

// Print it when run directly.
if (import.meta.filename === process.argv[1]) {
  const db = openDb();
  const s = computeGasStatus(db);
  db.close();
  console.log(`GAS STATUS - ${s.machine_id}\n`);
  console.log("How much the laser is on (REAL data)");
  console.log(`  Recorded time:     ${s.data_seconds} s`);
  console.log(`  Beam-on time:      ${s.beam_on_seconds} s`);
  console.log(`  Beam-on share:     ${s.beam_on_seconds} / ${s.data_seconds} = ${(s.beam_on_share * 100).toFixed(1)} %`);
  console.log(`  Per day (est.):    ${(s.beam_on_share * 100).toFixed(1)} % x ${s.machine_hours_per_day} h (SIMULATED shift) = ${s.beam_on_hours_per_day} beam-on h/day\n`);
  for (const p of s.parts) {
    console.log(`${p.name} [${p.part_id}] (SIMULATED stock)`);
    console.log(`  Use per day:       ${s.beam_on_hours_per_day} h / ${p.life_beam_on_hours} h per ${p.unit} = ${p.units_used_per_day} ${p.unit}s/day`);
    console.log(`  Reorder point:     ${p.units_used_per_day} x ${p.lead_time_days} days delivery + ${p.safety_stock} spare = ${p.reorder_point}`);
    console.log(`  On the shelf:      ${p.on_hand}   (about ${p.days_of_stock} days of use)`);
    console.log(`  Reorder?           ${p.needs_reorder ? `YES (${p.on_hand} is at or below ${p.reorder_point})` : "no"}`);
    if (p.needs_reorder) {
      console.log(`  Suggested order:   ${p.suggested_quantity} ${p.unit} x $${p.unit_price_usd} = $${p.suggested_total_usd} from ${p.supplier_id}${p.supplier_approved ? " (approved)" : " (NOT approved)"}`);
    }
    console.log("");
  }
  if (s.latest_incident) {
    const i = s.latest_incident;
    console.log(`Latest gas incident (REAL): ${i.started_at.slice(0, 19).replace("T", " ")} UTC, ${i.gases}, alarms ${i.alarm_numbers}`);
    console.log(`  ${i.program_stopped ? `Stopped program ${i.program_name} after ${i.seconds_to_program_stop?.toFixed(1)} s.` : "Did not stop a program."} Check the nitrogen supply and the compressor now.\n`);
  }
  for (const n of s.notes) console.log(`Note: ${n}`);
}
