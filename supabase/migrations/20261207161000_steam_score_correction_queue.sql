-- Private maintenance state. These tables confer no catalogue write permission.
CREATE SCHEMA IF NOT EXISTS catalogue_score_maintenance;
REVOKE ALL ON SCHEMA catalogue_score_maintenance FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE catalogue_score_maintenance.checkpoint (
  slot integer PRIMARY KEY CHECK (slot = 1),
  after_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
  completed boolean NOT NULL DEFAULT false
);
INSERT INTO catalogue_score_maintenance.checkpoint (slot) VALUES (1);

CREATE TABLE catalogue_score_maintenance.queue (
  game_id uuid PRIMARY KEY,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN (
    'queued', 'source-changed', 'identity-conflicted', 'unavailable',
    'insufficient-evidence', 'prepared', 'applied', 'published', 'verified'
  )),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_id uuid,
  lease_until timestamptz,
  observation jsonb,
  expires_at timestamptz,
  CHECK ((lease_id IS NULL) = (lease_until IS NULL)),
  CHECK ((observation IS NULL) = (expires_at IS NULL)),
  CHECK ((status IN ('prepared','applied','published','verified')) = (observation IS NOT NULL))
);
CREATE INDEX steam_score_correction_due ON catalogue_score_maintenance.queue (next_attempt_at, game_id)
  WHERE status IN ('queued', 'unavailable', 'prepared');

ALTER TABLE catalogue_score_maintenance.checkpoint ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalogue_score_maintenance.queue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA catalogue_score_maintenance FROM PUBLIC, anon, authenticated, service_role;
