import { healthFetch } from './health-fetch.mjs';
// Independent of publication ownership and the private write freeze.
// Only fixed anonymous URLs. Do not log remote text or follow redirects.
import {appendFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {countGameLinks} from './check-public-pages-health.mjs';
export async function checkPublicExpiry({send=healthFetch,clock=Date.now,observe=()=>{},receipt}={}) {
  const checks=[['/',['pages','runtime']],['/game/valheim',['catalogue']]];
  const failures=[];
  const sample={};
  let homeGeneration;
  for(const [path,guards] of checks){
    try{
      const response=await send('https://www.verdict.games'+path,{
        headers:{'User-Agent':'VerdictGames-Expiry/1.0'},
        redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(10000)});
      if(receipt && path==='/' && response.status===200) {
        homeGeneration=response.headers.get('x-verdict-generation');
        sample.build=response.headers.get('x-verdict-application-build');
        sample.games=await countGameLinks(response);
      }else await response.body?.cancel();
      if(path!=='/') sample.generation=response.headers.get('x-verdict-generation');
      if(response.status!==200 || !response.headers.get('content-type')?.includes('text/html')){
        failures.push(path+' HTTP '+response.status+' or invalid content type');
        if(response.status===429) break;
        continue;
      }
      for(const guard of guards){
        const raw=response.headers.get('x-verdict-'+guard+'-until');
        if(!/^\d{13}$/.test(raw??'')) failures.push(guard+' expiry unavailable');
        else {
          sample[guard]=Number(raw);
          const remaining=Number(raw)-clock();
          observe(guard,new Date(Number(raw)).toISOString(),remaining);
          if(remaining<=150*60000) failures.push(guard+' within 150 minutes of expiry or expired');
        }
      }
    }catch{failures.push(path+' read failed')}
  }
  if(receipt && !failures.length){
    for(const field of ['build','generation']){
      if(!/^[a-f0-9]{64}$/.test(sample[field]??'')) failures.push(field+' digest missing or invalid');
    }
    if(!(sample.games>=3)) failures.push('homepage has fewer than three distinct game links');
    if(sample.pages>sample.catalogue) failures.push('page validity exceeds catalogue validity');
    if(/^[a-f0-9]{64}$/.test(sample.generation??'') && homeGeneration!==sample.generation)
      failures.push('homepage and game generation missing or inconsistent');
    if(!failures.length) receipt({...sample,at:clock()});
  }
  return failures;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const failures=await checkPublicExpiry({receipt(sample){
    // Reuse the independent sample. Never add another hourly probe.
    if (process.env.GITHUB_OUTPUT && sample.pages - sample.at <= 6*3600000)
      appendFileSync(process.env.GITHUB_OUTPUT, 'renewal_due=true\n');
    console.log('Verified public observation '+JSON.stringify(sample));
  },observe(guard,deadline,remaining){
    const level=remaining<=6*3600000?'::warning::':'';
    console.log(level+'Verdict live '+guard+' valid until '+deadline);
  }});
  for(const reason of failures) console.error('::error::Verdict public delivery '+reason);
  if(failures.length)process.exitCode=1;
}
