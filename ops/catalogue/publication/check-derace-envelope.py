from pathlib import Path
import runpy,io,contextlib
root=Path(__file__).parent
with contextlib.redirect_stdout(io.StringIO()) as capture:
    test=runpy.run_path(str(root/'check-derace-repair.py'))
sql=capture.getvalue()
op=runpy.run_path(str(root/'prepare-derace-repair.py'))
print(sql)
print(sql.split('CREATE FUNCTION')[0].replace('CREATE TABLE catalogue_mutation.derace_receipt(game_id uuid primary key,prior jsonb not null,applied jsonb not null,reverted_at timestamptz);',''))
print(op['definition'](op['original']))
print("""
CREATE TRIGGER verify AFTER UPDATE ON public.games FOR EACH ROW EXECUTE FUNCTION catalogue_mutation.reject_scoped_publication_mutation();
CREATE TABLE public.scheduler_runs(started_at timestamptz,finished_at timestamptz);
CREATE TABLE catalogue_mutation.discovery_release(published_at timestamptz);
CREATE FUNCTION catalogue_mutation.software_freeze_valid() RETURNS bool LANGUAGE sql AS $$ SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex')='ed245efe97734f3fab7fa0e60418582d5fbce91b000030c2bb22d84d19993a4b' FROM pg_proc WHERE oid='catalogue_mutation.reject_scoped_publication_mutation()'::regprocedure $$;
DO $$ DECLARE r text; BEGIN FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname=r) THEN EXECUTE format('CREATE ROLE %I NOLOGIN',r); END IF; END LOOP; END $$;
""")
for undo in (False,True):
    print(op['render'](undo).replace(op['branch'],test['branch']))
print("ROLLBACK;")

