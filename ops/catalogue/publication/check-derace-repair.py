from pathlib import Path
import hashlib
src=Path('ops/catalogue/publication')
guard=(src/'install-vercel-rotation.sql').read_text().split('$guard$')[1]
assert hashlib.sha256(guard.encode()).hexdigest()=='ed245efe97734f3fab7fa0e60418582d5fbce91b000030c2bb22d84d19993a4b'
branch=(src/'derace-repair-branch.sql.in').read_text()
ids=','.join('"00000000-0000-4000-8000-00000000000%d"'%i for i in range(7))
branch=branch.replace('3ff64dd26d28c7feaf9fdca238c067f79858da9a2ade44ff323e39e13942b04d',hashlib.sha256(('['+ids+']').encode()).hexdigest())
print("""BEGIN ISOLATION LEVEL SERIALIZABLE;
DO $$BEGIN IF current_database() <> 'rotation_fixture_identity23' OR inet_server_addr()<>'127.0.0.1' THEN RAISE EXCEPTION 'fixture only'; END IF;END$$;
CREATE SCHEMA catalogue_mutation; CREATE TABLE catalogue_mutation.slug_owner(id uuid);
CREATE TABLE catalogue_mutation.derace_receipt(game_id uuid primary key,prior jsonb not null,applied jsonb not null,reverted_at timestamptz);
CREATE TABLE catalogue_mutation.scoped_withdrawal(game_id uuid primary key);
INSERT INTO catalogue_mutation.scoped_withdrawal SELECT ('00000000-0000-4000-8000-00000000000'||i)::uuid FROM generate_series(0,6) i;
CREATE TABLE public.games(id uuid primary key,slug text,rawg_id int,steam_app_id int,igdb_id int,release_date date,developer text,is_refreshing bool,is_adult bool,updated_at timestamptz,score integer);
INSERT INTO public.games VALUES('4dcb3ff1-d97f-41fc-be61-df651cfce155','derace',1016233,4362250,null,'2026-03-03','ManaWork',false,false,now(),10);
CREATE TABLE public.game_sources(game_id uuid,source_name text,source_game_id text);
INSERT INTO public.game_sources SELECT id,k,v FROM public.games CROSS JOIN (VALUES ('rawg','1016233'),('steam','4362250'),('igdb','393602')) a(k,v);
CREATE FUNCTION catalogue_mutation.reject_scoped_publication_mutation() RETURNS trigger LANGUAGE plpgsql SET search_path='pg_catalog' AS $g$"""+guard.replace('BEGIN','BEGIN\n'+branch,1)+"""$g$;
CREATE TRIGGER verify AFTER UPDATE ON public.games FOR EACH ROW EXECUTE FUNCTION catalogue_mutation.reject_scoped_publication_mutation();
DO $$ BEGIN
 BEGIN UPDATE public.games SET igdb_id=393602; RAISE EXCEPTION 'missing grant'; EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
 PERFORM set_config('verdict.derace_repair','restore-claim',true);
 BEGIN UPDATE public.games SET igdb_id=393602,score=90; RAISE EXCEPTION 'score'; EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
 BEGIN UPDATE public.games SET igdb_id=393601; RAISE EXCEPTION 'wrong'; EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
 BEGIN UPDATE public.game_sources SET game_id=null WHERE source_name='igdb'; UPDATE public.games SET igdb_id=393602; RAISE EXCEPTION 'unowned'; EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
 BEGIN INSERT INTO catalogue_mutation.scoped_withdrawal SELECT id FROM public.games; UPDATE public.games SET igdb_id=393602; RAISE EXCEPTION 'withdrawal'; EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
 UPDATE public.games SET igdb_id=393602;
 IF (SELECT count(*) FROM catalogue_mutation.derace_receipt)<>1 THEN RAISE EXCEPTION 'journal'; END IF;
 PERFORM set_config('verdict.derace_repair','undo-claim',true);
 BEGIN UPDATE catalogue_mutation.derace_receipt SET applied='{}'; UPDATE public.games SET igdb_id=null; RAISE EXCEPTION 'drift'; EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
 UPDATE public.games SET igdb_id=null;
 IF NOT EXISTS (SELECT FROM catalogue_mutation.derace_receipt WHERE reverted_at IS NOT NULL) THEN RAISE EXCEPTION 'undo'; END IF;
 PERFORM set_config('verdict.derace_repair','restore-claim',true);
 BEGIN UPDATE public.games SET igdb_id=393602; RAISE EXCEPTION 'replay'; EXCEPTION WHEN unique_violation THEN NULL; END;
END $$;
ROLLBACK;""")

