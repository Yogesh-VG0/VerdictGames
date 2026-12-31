import {editionKey} from '../../src/lib/external/catalogue-credits.mjs';
import {setTimeout as pause} from 'node:timers/promises';

const title = value => editionKey(value.replace(/\s+\((?:19|20)\d{2}\)\s*$/, ''));
export async function developerEvidence(row, matches){
  if (!process.env.RAWG_API_KEY || !Number.isSafeInteger(row.id) || !matches.some(g=>
    g.cover && g.involved_companies?.some(x=>x.developer) &&
    [g.name,...(g.alternative_names??[]).map(n=>n.name)].some(n=>n && title(n)===title(row.name)))) return;
  await pause(500);
  const url = new URL('https://api.rawg.io/api/games/'+row.id);
  url.searchParams.set('key',process.env.RAWG_API_KEY);
  const response=await fetch(url,{signal:AbortSignal.timeout(7500),redirect:'error'});
  if(!response.ok){
    if(response.status !== 404)throw Error('Developer lookup unavailable');
    return;
  }
  const result=await response.json();
  if(result?.id===row.id && result.name && editionKey(row.name)===editionKey(result.name) && result.developers?.length){
    return {rawg_id:row.id,title:row.name,developer:result.developers.map(d=>d.name).join(', ')};
  }
}
