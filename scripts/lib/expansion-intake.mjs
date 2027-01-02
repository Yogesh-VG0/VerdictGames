// Hints are never proposals, publication receipts or authorization.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {isFreshSlot} from '../../ops/maintenance-cron/slots.mjs';
import {matchesWriter} from '../../ops/maintenance-cron/vercel-rotation.mjs';
import {storefrontAdmissionConfig, storefrontDailyLimit, storefrontSlotLimit} from './storefront-admission-config.mjs';
import {isHeld} from './steam-intake-policy.mjs';
import {sameEdition} from '../../src/lib/external/igdb-edition.mjs';
import {classify,normalized} from '../expansion/screen.mjs';

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const id=n=>Number.isSafeInteger(n)&&n>0&&n<=2147483647;

export function hint(record){
  const {title,slug,developer,publisher,release_date,cover_image,platforms,genres}=record;
  return [record.id,record.app,digest([title,slug,developer,publisher,release_date,cover_image,
    [...platforms].sort(),[...genres].sort()])];
}
export function queueDigest(rows){
  const games=new Set(),apps=new Set();
  if(!Array.isArray(rows)||!rows.length||rows.length>20000)throw Error('Invalid intake size');
  for(const item of rows){
    if(!Array.isArray(item)||item.length!==3||!id(item[0])||!id(item[1])||
      !/^[a-f0-9]{64}$/.test(item[2])||games.has(item[0])||apps.has(item[1]))throw Error('Invalid intake hint');
    games.add(item[0]);apps.add(item[1]);
  }
  return digest(rows);
}

export function windowFor(rows,offset){
  if(!rows.length||!Number.isSafeInteger(offset)||offset<0||offset>=rows.length)throw Error('Stale intake checkpoint');
  return Array.from({length:Math.min(12,rows.length)},(_,i)=>{
    const index=(offset+i)%rows.length;
    const [game,app,signature]=rows[index];
    return {game,app,signature,index};
  });
}

export async function readIntakeWindow(sql,slot,env=process.env){
  if (!env.VERDICT_STOREFRONT_ADMISSION) return null;
  const config=storefrontAdmissionConfig(env.VERDICT_STOREFRONT_ADMISSION);
  if (!config) throw Error('Unqualified expansion activation');
  const pin=config.expansion;
  if(!pin)return null;
  if(!/^[a-f0-9]{64}$/.test(pin)||env.GITHUB_ACTIONS!=='true'||env.GITHUB_RUN_ATTEMPT!=='1'||
    env.GITHUB_REF!=='refs/heads/main'||env.GITHUB_REPOSITORY!=='Yogesh-VG0/VerdictGames'||
    env.CATALOGUE_BUDGET_JOB!=='refresh-upcoming-snapshot'||env.CATALOGUE_ROTATION_CLAIMED!=='true'||
    env.CATALOGUE_SCOPED_PUBLICATION_HOLD!=='true'||env.AUTOMATIC_SLOT!==slot||!isFreshSlot(slot)||
    !/T(02|08|14|20):53:00\.000Z$/.test(slot)||!env.VERIFIED_STOREFRONT_CHECKOUT||
    !matchesWriter(env,env.VERIFIED_STOREFRONT_CHECKOUT))
    throw Error('Unqualified expansion slot');
  const rows=JSON.parse(readFileSync(new URL('./expansion-hints.json',import.meta.url)));
  if(queueDigest(rows)!==pin)throw Error('Expansion pin mismatch');
  return sql.begin('read only',async tx=>{
    await tx.unsafe("SET LOCAL lock_timeout='200ms';SET LOCAL statement_timeout='1100ms';SET LOCAL transaction_timeout='3000ms'").simple();
    const [state]=await tx`SELECT pg_database_size(current_database())<294000000 AS fits,
      (SELECT count(*)::int FROM public.scheduler_runs WHERE job_name='refresh-upcoming-snapshot'
        AND started_at>=${slot.slice(0,10)+'T00:00:00.000Z'}::timestamptz
        AND metadata ? 'storefront_reservation'
        AND left(coalesce(metadata->>'nominal_slot',metadata->>'admission_slot'),10)=${slot.slice(0,10)}) AS reserved,
      (SELECT metadata->'expansion'->'next' FROM (
        SELECT metadata FROM public.scheduler_runs WHERE job_name='refresh-upcoming-snapshot'
          AND status='success' ORDER BY started_at DESC LIMIT 48
      ) r WHERE metadata->'expansion'->>'generation'=${pin}
        ORDER BY metadata->>'nominal_slot' DESC LIMIT 1) AS cursor`;
    if(state?.fits!==true)return null;
    if (!Number.isInteger(state.reserved) || state.reserved<0 || state.reserved>storefrontDailyLimit)
      throw Error('Invalid catalogue reservation count');
    const capacity=Math.min(storefrontSlotLimit(slot,pin),storefrontDailyLimit-state.reserved);
    const offset=state.cursor??0;
    if(capacity===0)return {generation:pin,total:rows.length,next:offset,capacity,hints:[]};
    const page=windowFor(rows,offset);
    const free=await tx`SELECT p.game FROM jsonb_to_recordset(${tx.json(page.map(({game,app})=>({game,app})))}::jsonb) p(game int,app int)
      WHERE NOT EXISTS (SELECT 1 FROM public.games WHERE igdb_id=p.game OR steam_app_id=p.app)
      AND NOT EXISTS (SELECT 1 FROM public.game_sources WHERE
        (source_name='igdb' AND source_game_id=p.game::text) OR
        (source_name='steam' AND source_game_id=p.app::text))`;
    const todo=new Set(free.map(x=>x.game));
    return {generation:pin,total:rows.length,next:(offset+page.length)%rows.length,capacity,
      hints:page.filter(x=>todo.has(x.game)&&!isHeld(x.game,x.app))};
  });
}

export function prepareLeads(window,games,other,now){
  const pending=[],held=[];
  const names=new Set(other.map(g=>normalized(g.name)));
  for(const h of window.hints){
    const defer=reason=>held.push({providerId:h.game,reason});
    const found=games.filter(g=>g.id===h.game);
    if(found.length!==1){defer('absent-or-ambiguous');continue;}
    const game=found[0];
    const input={...game,game_type:game.game_type===0?{id:0}:game.game_type};
    const {row,weight}=classify(input,now);
    if(!row||!weight||row.steam_app_id!==h.app||!sameEdition(row.title,game)||
      !game.external_games?.some(x=>x.external_game_source?.name==='Steam'&&x.uid===String(h.app))||
      !(game.cover?.width>=300&&game.cover.height>game.cover.width)||
      hint({...row,id:game.id,app:h.app})[2]!==h.signature){
      defer('expansion-source-drift');continue;
    }
    if(!normalized(row.title)||names.has(normalized(row.title))||!['released','upcoming'].includes(row.release_status)){
      defer('duplicate-or-unverified-release');continue;
    }
    names.add(normalized(row.title));
    pending.push({game,slug:row.slug,app:h.app,index:h.index,expansion:true,released:row.release_status==='released'});
  }
  return {pending,held};
}

export function steamEvidenceAllowed(game,store){
  return sameEdition(game.name,store)&&Array.isArray(store?.content_descriptors?.ids)&&
    store.content_descriptors.ids.every(n=>Number.isInteger(n)&&![1,3,4].includes(n));
}
