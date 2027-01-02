import {createHash} from 'node:crypto';
import {igdbEssentialRecord} from '../../src/lib/external/igdb-record.mjs';
import {titleKey} from '../../src/lib/utils/provider-title.mjs';
import {slugify} from '../../src/lib/utils/slug-format.mjs';
import {isWithdrawn,catalogueIdentityPath} from '../../src/lib/catalogue-identity.mjs';
import {isHeld} from '../lib/steam-intake-policy.mjs';
import {isSoundtrackBundle} from '../lib/essential-discovery.mjs';

export const hash=data=>createHash('sha256').update(data).digest('hex');
const roman={ii:2,iii:3,iv:4,v:5,vi:6,vii:7,viii:8,ix:9,x:10};
export const normalized=name=>titleKey(name?.replace(/\s*\((?:19|20)\d\d\)\s*$/,'')).replace(/\b(?:ii|iii|iv|v|vi|vii|viii|ix|x)\b/g,v=>roman[v]).replaceAll(' ','');
export function permitted(path){
 if(typeof path!=='string'||!path.trim()||/[\/\\?#%]/.test(path))return false;
 const p=catalogueIdentityPath('/game/'+path);
 return typeof p==='string'&&!isWithdrawn(hash(p));
}
export function classify(game,now){
 const reject=reason=>({reason});
 if(game.game_type?.id!==0||game.parent_game||game.version_parent||isSoundtrackBundle(game)||
 /\b(demo|trial|bundle|season pass|soundtrack|software|deluxe edition|collector.s edition|starter pack|expansion pack|wallpaper engine|game of the year edition|complete edition|ultimate edition|artbook|prologue)\b/i.test(game.name)||
 /offline|cancel|delist|early access|on hold/i.test(game.game_status?.status))return reject('product type or status');
 const row=igdbEssentialRecord(game,now);
 if(!row)return reject('content or metadata guard');
 const slug=slugify(row.title);
 if(!slug||!permitted(slug)||!permitted(game.slug)||isHeld(game.id,row.steam_app_id))return reject('visibility or intake hold');
 if(!row.release_date||(!['released','upcoming'].includes(row.release_status)&&!(row.release_status==null&&!game.game_status&&row.release_date<=now.toISOString().slice(0,10)&&game.release_dates?.some(d=>d.date===game.first_release_date&&d.date_format?.format==='YYYYMMDD'&&!d.status))))return reject('exact release evidence');
 if(!row.publisher||!row.developer||!row.platforms.length||!row.genres.length||!row.cover_image)return reject('missing company, platform, genre or art');
 if(!row.description||row.description.length<30)return reject('insufficient description');
 const external=new Set((game.external_games??[]).filter(v=>v.external_game_source?.name==='Steam').map(v=>String(v.uid)));
 if(external.size&&(!row.steam_app_id||external.size>1||!external.has(String(row.steam_app_id))))return reject('conflicting Steam claim');
 const source=(game.websites??[]).find(w=>w.type?.type==='Official Website'&&/^https:\/\//i.test(w.url))?.url;
 const weight=(game.total_rating_count??0)+4*(game.aggregated_rating_count??0)+2*(game.hypes??0);
 return {row:{...row,slug},source,weight};
}

export function screen(catalogue,games,now){
 const pool=[],held=[],ids=new Set(catalogue.map(g=>g.igdb_id)),names=new Set(catalogue.map(g=>normalized(g.title))),slugs=new Set(catalogue.map(g=>g.slug));
 const apps=new Map();
 for(const g of catalogue)if(g.steam_app_id)apps.set(g.steam_app_id,'existing');
 const candidates=[];
 for(const game of games){
  const item=classify(game,now);
  const app=item.row?.steam_app_id;
  if(app)apps.set(app,apps.has(app)?'shared':game.id);
  candidates.push({game,...item});
 }
 candidates.sort((a,b)=>(b.weight??0)-(a.weight??0)||a.game.id-b.game.id);
 for(const {game,row,source,weight,reason} of candidates){
  const key=normalized(game.name);
  const issue=reason||(ids.has(game.id)?'existing IGDB':!key||names.has(key)||slugs.has(row.slug)?'title or slug collision':
   row.steam_app_id && apps.get(row.steam_app_id)!==game.id?'shared Steam app':null);
  if(issue){held.push({id:game.id,reason:issue});continue}
  ids.add(game.id); names.add(key);slugs.add(row.slug);
  pool.push({row,weight,source:source??null,proof:hash(JSON.stringify(game)),state:'local-only',verification:'requires independent source, confirmed status and fresh claims'});
 }
 return {pool,held};
}
