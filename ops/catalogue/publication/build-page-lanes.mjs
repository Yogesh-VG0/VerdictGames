import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {prepareRenderedService} from './prepare-rendered-service.mjs';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const period=180000;
const lease=300000;
const hour=3600000;

export function hasNextCalendar(boundary,next){
  const key=new Date(boundary).toISOString().slice(0,7);
  return Array.isArray(next)&&next.length>0&&next.every(game=>
    typeof game?.releaseDate==='string'&&game.releaseDate.slice(0,7)===key);
}

// Never substitute a later observation time for the provider timestamp.
// Select only complete intervals and require useful overlap and extension.
export function coverageWindows({now,pages,expiresAt,upcoming,calendar,next=[],closedPages=false}){
  const a=Date.parse(upcoming),b=Date.parse(calendar);
  assert.ok([now,pages,expiresAt,a,b].every(Number.isSafeInteger)&&
    a<=now&&b<=now&&(closedPages===true?pages>0&&pages<=now:pages>now+65*60000)&&expiresAt>pages);
  const month=new Date(b);
  const boundary=Date.UTC(month.getUTCFullYear(),month.getUTCMonth()+1,1);
  const rollover=hasNextCalendar(boundary,next);
  const end=Math.min(expiresAt,Math.min(a,b)+12*hour,rollover?Infinity:boundary);
  const start=Math.ceil((now+60000)/period)*period;
  const windows=[];
  for(let issued=start;issued+lease<end;issued+=period)windows.push({issued,expires:issued+lease});
  // A crossing interval must be superseded by the midnight window.
  if(windows.at(-1)?.issued<boundary&&windows.at(-1).expires>=boundary)windows.pop();
  assert.ok(windows.length>1&&windows.length<=480&&windows.at(-1).expires>(closedPages?now+2*hour:pages+hour),
    'No qualifying extension from current provider evidence');
  return windows;
}

// An authenticated draft can contain several adjacent render batches. Page
// files remain content-addressed, and all pages are checked again by the
// serving packager using the generation and query plan for that lane.
export async function buildPageLanes({rendered,release,lanes,runtime,ranks,build}){
  const visible=new Map(release.gameApi.filter(([,v])=>v.kind==='related').map(([,v])=>[v.slug,v.id]));
  const slugs=new Map([...visible].map(([slug,id])=>[id,slug]));
  const packets={successor:[],recovery:[]};
  let application;
  for(const batch of rendered){
    const bytes=Buffer.from(batch.gzip,'base64');
    assert.ok(sha(bytes)===batch.pin);
    const result=JSON.parse(gunzipSync(bytes,{maxOutputLength:32*1024*1024}));
    function unpack({manifest,pin}){
      assert.ok(sha(JSON.stringify(manifest))===pin);
      const files=new Map(manifest.pages.map(({hash})=>[hash,Buffer.from(result.files[hash],'base64')]));
      return {manifest,pin,files};
    }
    const app=unpack(result.application);
    if(application){
      assert.equal(application.manifest.generation,app.manifest.generation);
      assert.deepEqual(application.manifest.pages.map(p=>p.path),app.manifest.pages.map(p=>p.path));
    }else application=app;
    for(const lane of Object.keys(packets))packets[lane].push(...result[lane].map(unpack));
  }
  const out=[];
  assert.equal(lanes.length,2);
  for(const [index,catalogues] of Object.values(packets).entries()){
    const {plan}=lanes[index],{source}=plan;
    assert.equal(source.generation,runtime[index].manifest.generation);
    assert.equal(plan.windows.length,catalogues.length);
    const ranking={generation:source.generation,epoch:source.epoch,revision:source.revision,
      slugs:ranks.slice(0,20).map(([,key,rank,id],i)=>{
        assert.ok(key==='verdict-250'&&rank===i+1&&slugs.has(id));
        return slugs.get(id);
      })};
    const pack=await prepareRenderedService({build,pin:runtime[index].pin,application,
      catalogue:catalogues[0],source,visible,ranking,now:plan.windows[0].issued,paired:{plan,catalogues}});
    assert.equal(pack.bindings.FROZEN_LEASE_PIN,plan.pin);
    assert.equal(Number(pack.bindings.SHELL_LAST_EXPIRES),plan.windows.at(-1).expires);
    assert.ok(!Buffer.from(pack.bytes).includes('globalThis.Date='));
    out.push(pack);
  }
  return out;
}
