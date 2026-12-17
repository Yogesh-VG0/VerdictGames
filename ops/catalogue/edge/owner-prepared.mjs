import { ownerRead } from './owner-read.mjs';
import { rowDigest } from './owner-evidence.mjs';
import { GAME_CARD_COLUMNS_WITH_DESC } from '../../../src/lib/db/columns.ts';
import { mapListRow } from '../../../src/lib/db/mappers.ts';

// Every membership and every game is read under the caller's RLS. No private
// response or bearer is stored. Changed, unknown or ambiguous rows use the app.
export function preparedOwner(pack,pin) {
  if(!/^[a-f0-9]{64}$/.test(pin)||!/^[a-f0-9]{64}$/.test(pack.generation)||
     ![pack.issued,pack.expires].every(Number.isSafeInteger)||pack.expires<=pack.issued||
     pack.expires-pack.issued>300000)throw Error('Invalid owner card lease');
  return {async fetch(request,env) {
    // These reads use only fresh Auth and RLS results. They never project
    // a game card, even when the card pack expires mid-request.
    const liveOnly=request.method==='HEAD' ||
      (request.method==='GET' && new URL(request.url).pathname==='/api/library/stats');
    const live=()=>env.OWNER_READ_ENABLED==='1'&&env.OWNER_CARD_PIN===pin&&
      env.PUBLIC_CATALOGUE_GENERATION===pack.generation&&Date.now()>=pack.issued&&
      (liveOnly || Date.now()<pack.expires);
    if(live()){
      const handle=ownerRead({origin:env.NEXT_PUBLIC_SUPABASE_URL,publishableKey:env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
        libraryStats:env.OWNER_STATS_ENABLED==='1',
        aggregateStats:env.OWNER_AGGREGATE_ENABLED==='1',
        columns:GAME_CARD_COLUMNS_WITH_DESC+',hltb_main,rawg_id,igdb_id,franchise',
        async project(list){
          if(liveOnly || !live())return null;
          const seen=new Set(),titles=new Set(),groups=new Set(),games=[];
          for(const {game} of list.entries.sort((a,b)=>a.position-b.position||a.id.localeCompare(b.id))){
            if(!game||seen.has(game.id))continue;
            const item=pack.cards[await rowDigest(game)];
            if(!item)return null;
            const [title,group,shape,serialized]=item;
            seen.add(game.id);
            if(!item.length)continue;
            if(titles.has(title)||groups.has(group))return null;
            titles.add(title);groups.add(group);
            const fields=pack.shapes[shape],values=JSON.parse(serialized),card=Object.create(null);
            if(fields.length!==values.length)return null;
            for(let i=0;i<fields.length;i++)card[fields[i]]=values[i];
            if(card.id!==game.id)return null;
            games.push(card);
          }
          return live()?mapListRow(list,games):null;
        }});
      const response=await handle(request);
      if(response&&live())return response;
    }
    return env.APP.fetch(request);
  }};
}
