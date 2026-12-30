import {readFile,writeFile} from 'node:fs/promises';
import {checkSurface} from './placement-rules.mjs';

const normalize = value => value.toLowerCase().replace(/\b(?:deluxe|ultimate|collector.s|game of the year|complete) edition\b/gu,'').replace(/[^\p{L}\p{N}]/gu,'');
const keys=['themes','modes','perspectives','type'];
/** @param {{ day:string, games:Array<Record<string, unknown>>, snapshots:Array<Record<string, unknown>>, expected?:string[], surfaces?:Array<{name:string, items:Array<{slug:string;title?:string;preview?:boolean;art?:string}>, filters?:Record<string,string>, status:number}> }} capture */
export function reviewSaved({day,games,snapshots,expected=[],surfaces=[]}){
  const bySlug=new Map(games.map(row=>[row.slug,row]));
  const sources=new Map(snapshots.map(row=>[row.id,row]));
  const report=[];
  for(const {name,items,filters={},status} of surfaces){
    const alerts=checkSurface(name,items,bySlug,day,filters);
    if(status!==200)alerts.push('unavailable');
    const seen=new Set();
    for(const item of items){
      const game=bySlug.get(item.slug);
      if(!game && item.preview && item.title){
        const key=normalize(item.title);
        if(seen.has(key))alerts.push('possible duplicate preview '+item.title);
        seen.add(key);
        continue;
      }
      if(!game){alerts.push('unverified '+item.slug);continue;}
      if(!game.safe)alerts.push('check visibility '+item.slug);
      const title=normalize(game.title);
      if(seen.has(title))alerts.push('possible edition duplicate '+item.slug);
      seen.add(title);
      const snapshot=sources.get(game.id);
      if(snapshot?.source===game.igdb_id){
        if(['Bundle','DLC','Expansion','Episode'].includes(snapshot.payload.type)&&!name.startsWith('related'))alerts.push('supplemental '+item.slug);
        for(const k of keys){
          if(!filters[k]) continue;
          const values=[snapshot.payload[k]].flat();
          if(!values.includes(filters[k])) alerts.push(k+' mismatch '+item.slug);
        }
      }else if(keys.some(k=>filters[k])) alerts.push('missing evidence '+item.slug);
      if(filters.genre==='Adventure'&&game.genres?.includes('RPG')&&game.genres?.includes('Strategy'))alerts.push('role-playing campaign '+item.slug);
    }
    const art=items.filter(x=>x.art).map(x=>x.art);
    report.push({name,count:items.length,alerts,...(art.length ? {
      previews:items.filter(x=>x.preview).length,
      portraits:art.filter(x=>x==='portrait').length,
      wide:art.filter(x=>x==='wide').length,
      missingCovers:art.filter(x=>x==='missing').length
    } : {})});
  }
  const missing=expected.filter(name=>!report.some(result=>result.name===name));
  return {checked:report.length,missing,flagged:report.filter(row=>row.alerts.length).length,report};
}
export async function runSaved(file,output){
  const capture=JSON.parse(await readFile(file,'utf8'));
  const result=reviewSaved(capture);
  await writeFile(output,JSON.stringify(result,null,2));
  console.log(JSON.stringify({checked:result.checked,missing:result.missing.length,flagged:result.flagged}));
  if(!result.checked||result.missing.length||result.flagged)process.exitCode=1;
}
