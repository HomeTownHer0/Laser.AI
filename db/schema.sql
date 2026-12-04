-- Laser Data MVP: database layout.
-- This exact file runs unchanged on SQLite (now, on the Mac) and on
-- Supabase Postgres (next step). Rules that keep it portable:
--   * Ids are TEXT made by our code (no auto-numbering, which differs).
--   * Times are TIMESTAMPTZ, always written as UTC text like
--     2021-03-09T10:30:03.000Z. SQLite keeps the text, Postgres parses it.
--   * Yes/no values are INTEGER 0 or 1 (works the same in both).
--   * Raw machine data is kept as JSON text, so nothing is ever lost.

-- One row per laser machine we read from.
CREATE TABLE IF NOT EXISTS machines (
  machine_id    TEXT PRIMARY KEY,
  display_name  TEXT NOT NULL,
  data_source   TEXT NOT NULL      -- where rows come from: a replayed recording or a live machine
);

-- One row per OPC UA signal (a "tag"): what the node id means.
CREATE TABLE IF NOT EXISTS signals (
  node_id      TEXT PRIMARY KEY,   -- TRUMPF node id, e.g. '35.StoppedMalfunction'
  signal_path  TEXT NOT NULL,      -- readable path, e.g. 'Machine/PartProgram/Status/StoppedMalfunction'
  data_type    TEXT                -- Boolean, UInt16, String, ...
);

-- Every value change the machine reported (program status, beam-on time, ...).
CREATE TABLE IF NOT EXISTS signal_readings (
  reading_id    TEXT PRIMARY KEY,  -- e.g. 'recordTruLaser.json#457'
  machine_id    TEXT NOT NULL REFERENCES machines (machine_id),
  node_id       TEXT NOT NULL REFERENCES signals (node_id),
  source_time   TIMESTAMPTZ NOT NULL,
  value_number  DOUBLE PRECISION,  -- filled for numbers and yes/no (1/0)
  value_text    TEXT,              -- filled for text values
  value_json    TEXT NOT NULL,     -- the value exactly as the machine sent it
  is_simulated  INTEGER NOT NULL DEFAULT 0  -- 0 = real machine data, 1 = made up by us
);

-- Every alarm, warning and message from the control (the "Messages" node).
CREATE TABLE IF NOT EXISTS alarm_events (
  event_id          TEXT PRIMARY KEY,
  machine_id        TEXT NOT NULL REFERENCES machines (machine_id),
  occurred_at       TIMESTAMPTZ NOT NULL,
  alarm_identifier  TEXT NOT NULL,   -- e.g. 'BasePlc.0.7.7090007'
  alarm_number      TEXT,            -- last part, e.g. '7090007' (what you look up in the manual)
  level             TEXT NOT NULL,   -- Error / Warning / Notification
  severity          INTEGER,         -- 800 / 400 / 200
  is_active         INTEGER NOT NULL,-- 1 = alarm came on, 0 = went off (or just a message)
  message           TEXT,
  source_component  TEXT,            -- BasePlc, BaseNc, BaseHmi, ...
  raw_json          TEXT NOT NULL,
  is_simulated      INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_readings_machine_time ON signal_readings (machine_id, source_time);
CREATE INDEX IF NOT EXISTS idx_alarms_machine_time   ON alarm_events (machine_id, occurred_at);
CREATE INDEX IF NOT EXISTS idx_alarms_number         ON alarm_events (alarm_number);

-- ---------------------------------------------------------------------
-- Built by our code from the raw rows above (step 2). Safe to rebuild:
-- the builder clears one machine's rows and writes them again.
-- ---------------------------------------------------------------------

-- One row each time a part program is started, until it ends or is aborted.
CREATE TABLE IF NOT EXISTS program_runs (
  run_id               TEXT PRIMARY KEY,  -- machine id + start time
  machine_id           TEXT NOT NULL REFERENCES machines (machine_id),
  program_name         TEXT,              -- from node 32, e.g. 'O_ABSTAND2'
  started_at           TIMESTAMPTZ NOT NULL,
  ended_at             TIMESTAMPTZ,       -- empty if still running when the data stops
  end_state            TEXT NOT NULL,     -- Ended (finished normally) / Aborted / Open
  stop_reason          TEXT,              -- Operator / Malfunction, if it was stopped before ending
  net_run_seconds      DOUBLE PRECISION,  -- highest value of node 43.NetRunTime in this run
  gross_run_seconds    DOUBLE PRECISION,  -- highest value of node 43.GrossRunTime
  beam_on_seconds      DOUBLE PRECISION,  -- highest value of node 59; empty if the machine sent none
  sheet_thickness_mm   DOUBLE PRECISION,  -- from node 147 (sheet technology)
  sheet_material       TEXT,              -- e.g. '1.4301-10'
  sheet_x_mm           DOUBLE PRECISION,
  sheet_y_mm           DOUBLE PRECISION,
  is_simulated         INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_runs_machine_time ON program_runs (machine_id, started_at);

-- One row per gas pressure incident: from the first gas alarm coming on
-- until every gas alarm has gone off again.
CREATE TABLE IF NOT EXISTS gas_incidents (
  incident_id              TEXT PRIMARY KEY,  -- machine id + start time
  machine_id               TEXT NOT NULL REFERENCES machines (machine_id),
  started_at               TIMESTAMPTZ NOT NULL,
  ended_at                 TIMESTAMPTZ,       -- empty if alarms were still on when the data stops
  duration_seconds         DOUBLE PRECISION,
  gases                    TEXT NOT NULL,     -- e.g. 'compressed air, nitrogen'
  alarm_numbers            TEXT NOT NULL,     -- in the order they first came on, e.g. '7190021, 7090007'
  first_alarm_number       TEXT NOT NULL,
  worst_level              TEXT NOT NULL,     -- Error / Warning
  run_id                   TEXT,              -- the program run it hit (program_runs.run_id), if any
  program_name             TEXT,
  program_stopped          INTEGER NOT NULL,  -- 1 = the program was stopped by a malfunction during the incident
  seconds_to_program_stop  DOUBLE PRECISION,  -- first gas alarm -> program stopped
  beam_on_seconds_in_run   DOUBLE PRECISION,  -- beam-on of that program run
  is_simulated             INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_gas_machine_time ON gas_incidents (machine_id, started_at);

-- ---------------------------------------------------------------------
-- Stockroom (step 3a). SIMULATED for now: loaded from data/sim/stockroom.json.
-- ---------------------------------------------------------------------

-- Who we can buy from. Only approved suppliers can ever get an order.
CREATE TABLE IF NOT EXISTS suppliers (
  supplier_id    TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  is_approved    INTEGER NOT NULL,   -- 1 = on the approved list, 0 = not
  payment_terms  TEXT,               -- e.g. 'Invoice, net 30'
  is_simulated   INTEGER NOT NULL DEFAULT 1
);

-- The consumables we track.
CREATE TABLE IF NOT EXISTS parts (
  part_id             TEXT PRIMARY KEY,
  name                TEXT NOT NULL,
  category            TEXT NOT NULL,      -- protective glass / nozzle / gas
  unit                TEXT NOT NULL,      -- piece / bundle
  unit_price_usd      DOUBLE PRECISION NOT NULL,
  life_beam_on_hours  DOUBLE PRECISION,   -- how many beam-on hours one unit lasts
  lead_time_days      DOUBLE PRECISION NOT NULL,  -- days from order to delivery
  safety_stock        INTEGER NOT NULL,   -- spares to keep on top of what we use during delivery
  supplier_id         TEXT NOT NULL REFERENCES suppliers (supplier_id),
  is_simulated        INTEGER NOT NULL DEFAULT 1
);

-- What is on the shelf right now.
CREATE TABLE IF NOT EXISTS stock (
  part_id       TEXT PRIMARY KEY REFERENCES parts (part_id),
  on_hand       INTEGER NOT NULL,
  counted_at    TIMESTAMPTZ NOT NULL,
  is_simulated  INTEGER NOT NULL DEFAULT 1
);
