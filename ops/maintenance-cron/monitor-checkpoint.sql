-- Optional installation for a trusted backend monitor. Review before applying.
-- Roll back by disabling MONITOR_CHECKPOINT_V1. Keep this singleton for recovery.
BEGIN;
SET LOCAL lock_timeout='200ms';
SET LOCAL statement_timeout='1500ms';
CREATE SCHEMA verdict_monitor;
REVOKE ALL ON SCHEMA verdict_monitor FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE verdict_monitor.checkpoint (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  payload text NOT NULL CHECK(octet_length(payload) BETWEEN 2 AND 163840),
  digest text NOT NULL CHECK(digest=encode(sha256(convert_to(payload,'UTF8')),'hex')),
  saved_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE verdict_monitor.checkpoint ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE verdict_monitor.checkpoint FROM PUBLIC,anon,authenticated,service_role;
-- Keep one copy even after the acknowledgement replaces pendingReport.
CREATE TABLE verdict_monitor.week_report (
  through_day date PRIMARY KEY CHECK(through_day = DATE '2027-01-09'),
  body text NOT NULL CHECK(octet_length(body) BETWEEN 1 AND 80000),
  digest text NOT NULL CHECK(digest=encode(sha256(convert_to(body,'UTF8')),'hex'))
);
ALTER TABLE verdict_monitor.week_report ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE verdict_monitor.week_report FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
