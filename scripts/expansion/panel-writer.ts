import type {Sql, TransactionSql} from 'postgres';
import {isPublicContentAllowed} from '../../src/lib/utils/public-safety.mjs';
import {keyFor,validateSnapshot} from '../../src/lib/services/panel-snapshot';
import {preparePanel} from './panels';

const maximumPayload=32000;
const guard=295000000;

type Reservation={slot:string;until:number;game:string;app:number;maxRequests:4};
type Reserve=(id:string,app:number,revision:string)=>Promise<Reservation|null>;
type Game={id:string;slug:string;title:string;steam_app_id:number;revision:string;is_adult:boolean};
async function check(tx:TransactionSql,id:string){
 await tx`SET LOCAL lock_timeout='150ms'`;
 await tx`SET LOCAL statement_timeout='800ms'`;
 await tx`SET LOCAL ROLE anon`;
 const [game]=await tx<Game[]>`SELECT id,slug,title,steam_app_id,updated_at::text AS revision,
    is_adult,tags,genres,description FROM public.games WHERE id=${id}::uuid
    AND steam_app_id>0 AND is_adult IS FALSE AND is_provisional IS NOT TRUE AND explore_primary_safe IS TRUE`;
 await tx`RESET ROLE`;
 if(!game || !game.title || !isPublicContentAllowed(game))throw Error('ineligible listing');
 const app=game.steam_app_id;
 const [row]=await tx`SELECT pg_database_size(current_database()) AS bytes
    WHERE NOT EXISTS(SELECT FROM catalogue_mutation.scoped_withdrawal WHERE game_id=${id}::uuid)
    AND NOT EXISTS(SELECT FROM public.games WHERE steam_app_id=${app} AND id<>${id}::uuid)
    AND (SELECT array_agg(game_id) FROM (SELECT game_id FROM public.game_sources WHERE
      source_name='steam' AND source_game_id=${String(app)} LIMIT 2) owners)=ARRAY[${id}::uuid]`;
 const bytes=Number(row?.bytes);
 if(!Number.isSafeInteger(bytes)||bytes<=0||bytes+4*maximumPayload>guard)throw Error('ownership or storage unavailable');
 const key=keyFor(game.id,app);
 const [prior]=await tx`SELECT saved_at::text AS token,payload FROM public.discovery_groups WHERE key=${key}`;
 return {game,key,token:prior?.token??null,previous:prior?.payload};
}

// A trusted scheduler supplies its existing exclusive slot and durable budget
// reservation. No visitor or provider receives a database credential. A crash
// consumes the reservation. Never perform network fetches inside transactions.
export async function publishPanel(sql:Sql,id:string,reserve:Reserve) {
 const old=await sql.begin('read only',tx=>check(tx,id));
 const {game}=old;
 const app=game.steam_app_id;
 if(old.previous?.at>Date.now()-24*3600000){
   validateSnapshot(old.previous,game.id,game.slug,app,Date.now());
   return {status:'recent'};
 }
 const grant=await reserve(game.id,app,game.revision);
 if(!grant||!grant.slot||grant.maxRequests!==4||grant.game!==game.id||grant.app!==app||
    !Number.isSafeInteger(grant.until)||grant.until<=Date.now()||grant.until>Date.now()+30*60000)
   throw Error('no active provider reservation');
 const panel=await preparePanel({...game,app,public:true,verified:true,adult:false},
   n=>n===grant.maxRequests,undefined,old.previous);
 return sql.begin('isolation level serializable',async tx=>{
   const current=await check(tx,id);
   if(grant.until<=Date.now()||current.key!==panel.key||current.game.revision!==panel.revision||
     current.game.slug!==game.slug||current.game.title!==game.title||current.token!==old.token||
     (current.previous && !(panel.payload.at>current.previous.at)))throw Error('changed panel authority');
   const body=JSON.stringify(panel.payload);
   const rows=old.token===null
    ?await tx`INSERT INTO public.discovery_groups(key,payload)
        SELECT ${panel.key},${body}::jsonb WHERE clock_timestamp()<to_timestamp(${grant.until}/1000.0)
        ON CONFLICT(key) DO NOTHING RETURNING key`
    :await tx`UPDATE public.discovery_groups SET payload=${body}::jsonb,saved_at=clock_timestamp()
        WHERE key=${panel.key} AND saved_at=${old.token}::timestamptz AND clock_timestamp()<to_timestamp(${grant.until}/1000.0)
        RETURNING key`;
   if(rows.length!==1||rows[0].key!==panel.key)throw Error('concurrent panel change');
   const [receipt]=await tx`SELECT payload=${body}::jsonb AS matches,pg_database_size(current_database()) AS bytes
     FROM public.discovery_groups WHERE key=${panel.key}`;
   if(receipt?.matches!==true||!(Number(receipt.bytes)<=guard))throw Error('panel verification failed');
   return {status:'saved',key:panel.key,slot:grant.slot,observedAt:panel.payload.at};
 });
}
