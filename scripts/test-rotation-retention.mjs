import {pruneSql} from './lib/rotation-retention.mjs';
// Emit a rollback-only rehearsal for an empty local PostgreSQL database.
console.log(`BEGIN;
CREATE SCHEMA catalogue_mutation;
CREATE TABLE public.games AS SELECT md5(i::text)::uuid id,i::text slug,i rawg_id,i igdb_id,i steam_app_id,now()-interval '1 day' last_enriched_at FROM generate_series(1,1000)i;
CREATE TABLE catalogue_mutation.scoped_withdrawal AS SELECT id game_id FROM games WHERE rawg_id=2;
CREATE TABLE catalogue_mutation.rotation_undo AS SELECT id game_id,now()-n*interval '1 day' lease,
jsonb_build_array(slug,rawg_id,igdb_id,steam_app_id) identity_keys,jsonb_build_object('last_enriched_at',null) prior,
jsonb_build_object('last_enriched_at',last_enriched_at) applied,
jsonb_build_object('job','re-enrich','game_id',id,'failures',case when rawg_id=3 then 1 else 0 end) due_after,null::timestamptz reverted_at
FROM games CROSS JOIN unnest(array[1,60,61]) n WHERE rawg_id<>1 OR n=61;
CREATE TEMP TABLE baseline AS SELECT * FROM catalogue_mutation.rotation_undo;
WITH removed AS (${pruneSql}) SELECT count(*) FROM removed;
DO $$ BEGIN
 IF (SELECT count(*) FROM baseline)-(SELECT count(*) FROM catalogue_mutation.rotation_undo)<>500 OR
 EXISTS (SELECT * FROM baseline WHERE lease>=now()-interval '45 days 10 minutes' OR game_id IN (SELECT id FROM games WHERE rawg_id<=3)
 EXCEPT ALL SELECT * FROM catalogue_mutation.rotation_undo) OR
 EXISTS (SELECT game_id,max(lease) FROM baseline GROUP BY game_id EXCEPT SELECT game_id,max(lease) FROM catalogue_mutation.rotation_undo GROUP BY game_id)
 THEN RAISE EXCEPTION 'Retention changed coverage or protected records'; END IF;
END $$;
SELECT count(*) AS identical_45_day_inputs FROM baseline WHERE lease>=now()-interval '45 days 10 minutes';
ROLLBACK;`);