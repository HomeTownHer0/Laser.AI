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
-- "Why did my laser stop?" (step 6). Built by our code from the raw rows.
-- ---------------------------------------------------------------------

-- One row each time a running program was stopped: who/what stopped it,
-- the alarms just before, and how long the machine stood still.
CREATE TABLE IF NOT EXISTS stops (
  stop_id            TEXT PRIMARY KEY,   -- machine id + stop time
  machine_id         TEXT NOT NULL REFERENCES machines (machine_id),
  run_id             TEXT,               -- the program run it happened in (program_runs.run_id)
  program_name       TEXT,
  stopped_at         TIMESTAMPTZ NOT NULL,
  restarted_at       TIMESTAMPTZ,        -- when a program ran again; empty if the data ends first
  down_seconds       DOUBLE PRECISION NOT NULL,
  down_until_end     INTEGER NOT NULL,   -- 1 = still down when the recording ends ("or more")
  stopped_by         TEXT NOT NULL,      -- Operator / Malfunction / Unknown
  kind               TEXT NOT NULL,      -- fault / operator stop / short pause
  outcome            TEXT NOT NULL,      -- resumed / aborted
  alarm_count        INTEGER NOT NULL,   -- errors and warnings from 30 s before to 3 s after the stop
  main_alarm_number  TEXT,               -- the first error (else warning) still on at the stop
  main_alarm_text    TEXT,
  alarms             TEXT,               -- all of them, in time order: 'hh:mm:ss Level number: text | ...'
  is_simulated       INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_stops_machine_time ON stops (machine_id, stopped_at);

-- One row per AI investigation of a fault (step 8). Written by our server, not by the AI:
-- the AI only reads the collected data and answers; our code stores the answer.
CREATE TABLE IF NOT EXISTS investigations (
  stop_id        TEXT PRIMARY KEY REFERENCES stops (stop_id) ON DELETE CASCADE,
  machine_id     TEXT NOT NULL REFERENCES machines (machine_id),
  status         TEXT NOT NULL,      -- investigating / done / failed / not set up
  analyzer       TEXT,               -- claude-code (your Claude login) / anthropic-api (API key)
  started_at     TIMESTAMPTZ NOT NULL,
  finished_at    TIMESTAMPTZ,
  headline       TEXT,
  what_happened  TEXT,
  likely_cause   TEXT,
  where_to_look  TEXT,               -- shop supply / machine / handling / operator
  checks         TEXT,               -- JSON list of things to check
  context_used   TEXT,               -- the events the AI was given, so every answer can be checked
  error          TEXT,
  timeline       TEXT,               -- JSON: [{time, event}] the chain of events, in order
  confidence     TEXT,               -- high / medium / low
  confidence_reason TEXT,
  key_events     TEXT,               -- JSON: [{line}] the key facts of the case (line in events_used), in time order
  data_used      TEXT,               -- e.g. '42 machine events, 10:28:09-10:30:13'
  events_used    TEXT,               -- JSON: the exact events the AI read, in plain words [{t, text}]
  case_reasoning TEXT,               -- what the key facts point to, taken together
  case_conclusion TEXT               -- the most likely cause and where to look
);
