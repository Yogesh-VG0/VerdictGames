import {checkedNews} from '@/lib/external/steam-news-items';
import {createHash} from 'node:crypto';
import {getServerSupabase} from '@/lib/supabase/server';
import {createRelatedReadCoalescer} from './related-read';
import type {getSteamNews, getSteamAchievementPage, extractSystemRequirements} from '@/lib/external/steam';


export type Fields={
 news: Awaited<ReturnType<typeof getSteamNews>>;
 achievements: Awaited<ReturnType<typeof getSteamAchievementPage>> | null;
 requirements: ReturnType<typeof extractSystemRequirements>;
};
type Snapshot={version:1;achievementStatus?:'unavailable';id:string;app:number;slug:string;source:'steam';at:number;fields:Fields};
export function keyFor(id:string,app:number){
 if(!id||!Number.isSafeInteger(app)||app<=0)throw Error('invalid listing');
 return 'panel:'+createHash('sha256').update(JSON.stringify([id,app])).digest('hex');
}
export function validateSnapshot(value:unknown,id:string,slug:string,app:number,now:number){
 const s=value as Snapshot;
 if(s?.version!==1||s.source!=='steam'||s.id!==id||s.slug!==slug||s.app!==app||
    !Number.isSafeInteger(s.at)||s.at>now||now-s.at>=48*3600000||
    !Array.isArray(s.fields?.news)||s.fields.news.length>20||checkedNews(s.fields.news,app).length!==s.fields.news.length||
    (s.fields.achievements===null ? s.achievementStatus!=='unavailable' :
      s.achievementStatus!==undefined || !Array.isArray(s.fields?.achievements?.achievements) ||
      !Number.isSafeInteger(s.fields.achievements.total) ||
      s.fields.achievements.total<s.fields.achievements.achievements.length) ||
    !Object.hasOwn(s.fields,'requirements'))throw Error('missing or stale Steam projection');
 return s;
}
function observed(value:Snapshot,id:string,slug:string,app:number){
 const s=validateSnapshot(value,id,slug,app,Date.now());
 return {...s.fields,source:s.source,observedAt:new Date(s.at).toISOString()};
}
const pending=createRelatedReadCoalescer<Snapshot>();
const cache=new Map<string,{until:number;value:Snapshot}>();
// This cache never establishes eligibility. Each caller resolves the public game first.
export async function panelSnapshot(id:string,slug:string,app:number){
 const key=keyFor(id,app);
 const hit=cache.get(key);
 if(hit&&hit.until>Date.now())return observed(hit.value,id,slug,app);
 const s=await pending(key,async()=>{
  const {data,error}=await getServerSupabase().from('discovery_groups').select('payload')
   .eq('key',key).abortSignal(AbortSignal.timeout(1100)).maybeSingle();
  if(error)throw error;
  const value=validateSnapshot(data?.payload,id,slug,app,Date.now());
  if(cache.size>=64)cache.delete(cache.keys().next().value!);
  cache.set(key,{until:Math.min(value.at+48*3600000,Date.now()+60000),value});
  return value;
 });
 return observed(s,id,slug,app);
}
export async function panelForRequest(id:string,slug:string,app:number) {
  const mode=process.env.VERDICT_SAVED_STEAM_PANELS;
  if(mode==='1') return panelSnapshot(id,slug,app);
  if(mode!=='prefer') return null;
  // Gradual rollout while the publisher is filling the catalogue. An absent
  // or unusable row retains the previous interactive provider behaviour.
  try { return await panelSnapshot(id,slug,app); }
  catch { return null; }
}