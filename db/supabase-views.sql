-- Supabase only: easy-to-read views for looking at the data in the Supabase Table Editor.
-- They hold no data of their own; they read the tables. security_invoker = on makes them
-- obey the same locks as the tables, so the public API still sees nothing.

-- One line per machine: what it did and how much it stood still.
CREATE OR REPLACE VIEW machine_overview WITH (security_invoker = on) AS
SELECT
  m.machine_id                                                   AS machine,
  m.display_name                                                 AS description,
  (SELECT MIN(source_time) FROM signal_readings r WHERE r.machine_id = m.machine_id) AS data_from,
  (SELECT MAX(source_time) FROM signal_readings r WHERE r.machine_id = m.machine_id) AS data_to,
  (SELECT COUNT(*) FROM program_runs p WHERE p.machine_id = m.machine_id)             AS program_runs,
  (SELECT COUNT(*) FROM stops s WHERE s.machine_id = m.machine_id AND s.kind = 'fault')         AS faults,
  (SELECT COUNT(*) FROM stops s WHERE s.machine_id = m.machine_id AND s.kind = 'operator stop') AS operator_stops,
  (SELECT COUNT(*) FROM stops s WHERE s.machine_id = m.machine_id AND s.kind = 'short pause')   AS short_pauses,
  (SELECT ROUND(SUM(down_seconds)::numeric) FROM stops s WHERE s.machine_id = m.machine_id AND s.kind <> 'short pause') AS seconds_down,
  (SELECT SUM(beam_on_seconds) FROM program_runs p WHERE p.machine_id = m.machine_id) AS beam_on_seconds
FROM machines m;

-- The stop ledger: every stop that matters (short pauses left out), newest first.
CREATE OR REPLACE VIEW stop_ledger WITH (security_invoker = on) AS
SELECT
  s.machine_id                                         AS machine,
  to_char(s.stopped_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') AS stopped_at_utc,
  s.program_name                                       AS program,
  s.kind,
  s.stopped_by,
  ROUND(s.down_seconds::numeric) || CASE WHEN s.down_until_end = 1 THEN '+ s' ELSE ' s' END AS time_down,
  s.main_alarm_number                                  AS alarm,
  s.main_alarm_text                                    AS likely_cause,
  s.alarms                                             AS all_alarms_around_the_stop
FROM stops s
WHERE s.kind <> 'short pause'
ORDER BY s.stopped_at DESC;

REVOKE ALL ON machine_overview, stop_ledger FROM anon, authenticated;
