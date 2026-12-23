"""Emit a reviewed transaction body. No database connection or commit."""
import hashlib
from pathlib import Path

root = Path(__file__).parent
original = (root / 'install-vercel-rotation.sql').read_text().split('$guard$')[1]
digest = 'ed245efe97734f3fab7fa0e60418582d5fbce91b000030c2bb22d84d19993a4b'
if hashlib.sha256(original.encode()).hexdigest() != digest:
    raise ValueError('Unexpected baseline')
branch = (root / 'derace-repair-branch.sql.in').read_text()
reviewed = original.replace('BEGIN', 'BEGIN\n' + branch, 1)
guard = 'catalogue_mutation.reject_scoped_publication_mutation'
game = '4dcb3ff1-d97f-41fc-be61-df651cfce155'


def definition(source):
    return (f"CREATE OR REPLACE FUNCTION {guard}() RETURNS trigger "
            "LANGUAGE plpgsql SET search_path='pg_catalog' AS $guard$" + source + "$guard$;")


def render(inverse=False):
    direction = 'undo-claim' if inverse else 'restore-claim'
    change = 'NULL' if inverse else '393602'
    receipt = '' if inverse else """
CREATE TABLE catalogue_mutation.derace_receipt(
 game_id uuid PRIMARY KEY CHECK(game_id='4dcb3ff1-d97f-41fc-be61-df651cfce155'),
 prior jsonb NOT NULL, applied jsonb NOT NULL, reverted_at timestamptz);
ALTER TABLE catalogue_mutation.derace_receipt ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON catalogue_mutation.derace_receipt FROM PUBLIC, anon, authenticated, service_role;
"""
    return f"""
SET LOCAL lock_timeout='200ms';
SET LOCAL statement_timeout='1400ms';
SET LOCAL transaction_timeout='4500ms';
SET LOCAL search_path=pg_catalog;
DO $gate$
BEGIN
 IF current_setting('transaction_isolation') <> 'serializable' OR current_user <> 'postgres'
    OR session_user <> 'postgres' OR catalogue_mutation.software_freeze_valid() IS NOT TRUE
    OR (SELECT encode(sha256(convert_to(replace(prosrc,chr(13)||chr(10),chr(10)),'UTF8')),'hex')
        FROM pg_proc WHERE oid='{guard}()'::regprocedure) IS DISTINCT FROM '{digest}'
    OR EXISTS(SELECT FROM public.scheduler_runs WHERE started_at>now()-interval '3 hours' AND finished_at IS NULL)
    OR EXISTS(SELECT FROM catalogue_mutation.discovery_release WHERE published_at IS NULL)
 THEN RAISE EXCEPTION 'Publication state changed'; END IF;
 PERFORM 1 FROM public.game_sources WHERE game_id='{game}' AND source_name IN ('steam','igdb','rawg') FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Missing ownership'; END IF;
END $gate$;
{receipt}
{definition(reviewed)}
SET LOCAL verdict.derace_repair='{direction}';
UPDATE public.games SET igdb_id={change} WHERE id='{game}' AND NOT is_adult AND NOT is_refreshing;
SET CONSTRAINTS ALL IMMEDIATE;
{definition(original)}
DO $final$
BEGIN
 IF catalogue_mutation.software_freeze_valid() IS NOT TRUE OR NOT EXISTS (
    SELECT FROM public.games g JOIN catalogue_mutation.derace_receipt r ON r.game_id=g.id
    WHERE g.id='{game}' AND g.igdb_id IS NOT DISTINCT FROM {change}::int
      AND r.reverted_at IS {'NOT ' if inverse else ''}NULL
      AND {'r.prior' if inverse else 'r.applied'}-'updated_at'=to_jsonb(g)-'updated_at')
 THEN RAISE EXCEPTION 'Claim receipt mismatch'; END IF;
END $final$;
"""


if __name__ == '__main__':
    print('BEGIN ISOLATION LEVEL SERIALIZABLE;' + render() + 'ROLLBACK;')
