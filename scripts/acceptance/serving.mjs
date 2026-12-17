// Run inventory.mjs first. This gate consumes private traces without replaying writes.
// node scripts/acceptance/serving.mjs <private-evidence.json> > <private-report.json>
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { applicationRouter } from '../../ops/catalogue/edge/application-router.mjs';

const brands = [...readdirSync('public').map(f=>'/'+f),'/apple-icon.png','/icon.png','/favicon.ico','/_next/image'];
const internal = new Set([...readFileSync('ops/catalogue/edge/precomputed-browse-worker.mjs','utf8')
  .matchAll(/url\.pathname\s*={2,3}\s*['"](\/api\/internal\/[\w-]+)['"]/g)].map(m=>m[1]));
const roles = ['ORIGIN', 'OWNER', 'SEARCH', 'EXPLORE', 'SHELL'];
const origin = 'https://www.verdict.games';
const pin = 'a'.repeat(64);
const digest = /^[0-9a-f]{64}$/;
const unique = values => [...new Set(values)];
const key = (method, path) => method + ' ' + path;
const site = (file, entry) => file + '#' + entry.offset;
const match = (url, path) => {
  const parts = path.split('/');
  const pattern = url.split('/');
  return parts.length === pattern.length && pattern.every((p,i) =>
    p === parts[i] || (/^\[\w+\]$/.test(p) && parts[i].length > 0));
};

// Exercise actual gateway selection without any outbound requests or real credentials.
async function expectedRole({path, method, mine, personal, discovery}) {
  let selected;
  const env = {RELEASE_PIN:pin};
  for (const role of roles) env[role] = {fetch(input) {
    selected = role;
    return new Response(null,{headers:{'x-verdict-binding-pin':input.headers.get('x-verdict-binding-pin')}});
  }};
  const headers = {'cf-connecting-ip':'192.0.2.' + (++probe % 250 + 1)};
  if (personal) headers.cookie = 'fixture=1';
  if (discovery) headers['x-verdict-public'] = 'discovery';
  const request = new Request(origin+path.replace(/\[\w+\]/g,'fixture')+(mine?'?scope=mine':''),{method,headers});
  await applicationRouter(pin).fetch(request,env);
  return selected;
}
let probe = 0;

export function dependencies({routes,modules}) {
  const records = routes.filter(r=>r.type!=='absent route');
  const items = records.flatMap(r=>r.handlers.map(method=>key(method,r.url)));
  const actions = new Set(), calls = new Map();
  for(const route of records.filter(r=>r.type==='page')){
    for(const file of route.dependencies){
      const mod=modules[file];
      for(const entry of mod.entries)
        if(['control','form','link','option'].includes(entry.kind)) actions.add(site(file,entry));
      for(const value of mod.api){
        const path=value.replace(/\$\{(?:params|suffix|query).*$/,'').replace(/\$\{[^}]*\}/g,'_');
        if(path.endsWith('/') || path.includes('$'))continue;
        const target=records.find(r=>r.url===path)??records.find(r=>match(r.url,path));
        const url=target?.url??path;
        if(!calls.has(url))calls.set(url,{url,handler:!!target||internal.has(url),binding:internal.has(url)?'CATALOGUE':'APP',parents:new Set()});
        calls.get(url).parents.add(route.url);
      }
    }
  }
  return {items,actions:[...actions],calls:[...calls.values()].map(c=>({...c,parents:[...c.parents]}))};
}

// Attach before navigation and keep listening through the last asserted interaction.
// No bodies, credentials, query values, profile names or third-party URLs are saved.
export function observe(page, base, inventory) {
  const requests=[], errors=[], pending=new Map();
  const local=new URL(base).origin;
  const start=req=>{
    const u=new URL(req.url());
    const internal=u.origin===local;
    const path=u.pathname.replace(/\/$/,'')||'/';
    const url=internal && (inventory.routes.find(r=>r.url===path)??inventory.routes.find(r=>match(r.url,path)))?.url;
    const headers=req.headers();
    const asset=internal && /^\/(?:catalogue-runtime\/)?_next\/static\/[a-zA-Z0-9_./\[\]-]+$/.test(path);
    const row={personal:!!(headers.cookie||headers.authorization),method:req.method(),path:url|| (asset||brands.includes(path)?path:internal?'[unknown]':'[external]'),
      kind:req.resourceType(),mine:u.search==='?scope=mine',discovery:headers['x-verdict-public']==='discovery',
      status:0};
    requests.push(row);
    pending.set(req,row);
  };
  const response=res=>{
    const row=pending.get(res.request());
    if(!row)return;
    const h=res.headers();
    row.status=res.status();
    row.noStore=/\bno-store\b/i.test(h['cache-control']??'');
    const generation=h['x-verdict-generation'];
    if(generation)row.generation=digest.test(generation)?generation:'invalid';
  };
  const finish=req=>pending.delete(req);
  const fail=req=>{const row=pending.get(req);if(row)row.status=0;finish(req)};
  const error=()=>errors.push('pageerror');
  const events={request:start,response,requestfinished:finish,requestfailed:fail,pageerror:error};
  for(const [event,listener] of Object.entries(events))page.on(event,listener);
  return ()=>{
    for(const [event,listener] of Object.entries(events))page.off(event,listener);
    for(const row of pending.values())row.status=0;
    return {requests,errors};
  };
}

// Trusted, private harness adds a per-request receipt after correlating Worker traces.
// A browser header or timing alone cannot verify the backend service, CPU or pin.
export async function assess(inventory,{generation,release,traces=[],assets=[],actions=[],bindings={},backend=[]}){
  const catalog=dependencies(inventory);
  const failures=[],seen=new Set(),observedAssets=new Set(),costs=[];
  if(!digest.test(generation)||!digest.test(release))throw Error('Expected generation and release digests');
  if(!assets.length)failures.push('missing asset inventory');
  for(const call of catalog.calls)if(!call.handler)failures.push('unresolved '+call.url);
  for(const [i,trace] of traces.entries()){
    if(trace.errors?.length)failures.push('page errors '+i);
    if(!trace.requests?.length)failures.push('no requests '+i);
    for(const [j,row] of (trace.requests??[]).entries()){
      const issues=[];
      const {method,path,status,receipt}=row;
      const id=key(method,path);
      const runtime=brands.includes(path)||path.startsWith('/_next/static/')||path.startsWith('/catalogue-runtime/');
      const negative=[400,401,403,404,405,409,422,429].includes(status)&&row.receipt?.expectedStatus===status;
      const redirect=[301,302,303,307,308].includes(status)&&row.receipt?.expectedStatus===status&&
        row.receipt?.destinationVerified===true;
      if(!negative&&!redirect&&(!Number.isInteger(status)||status<200||status>=300))issues.push('HTTP '+status);
      if(negative&&!row.noStore)issues.push('cacheable denial');
      if(path!=='[external]'){
        if(!runtime&&!catalog.items.includes(id)&&!(method==='HEAD'&&catalog.items.includes(key('GET',path))))issues.push('missing handler');
        if(row.generation!==undefined&&row.generation!==generation)issues.push('stale generation');
        if((row.personal||receipt?.personal||/^(?:\/api)?\/(?:admin|library|settings|auth|profile|lists|reset-password)(?:\/|$)/.test(path))&&!row.noStore)issues.push('private cache policy');
        if(!receipt)issues.push('unverified service');
        else {
          const role=runtime?bindings[path]:await expectedRole({...row,personal:row.personal||receipt.personal});
          if(!role||![...roles,'GATEWAY'].includes(role)||receipt.role!==role)issues.push('wrong binding');
          if(receipt.release!==release||receipt.generation!==generation)issues.push('wrong pin');
          if(receipt.contract!==true)issues.push('unverified response contract');
          if(receipt.fallback!==false)issues.push('application fallback');
          if(!Number.isFinite(receipt.maxCpuMs)||receipt.maxCpuMs<0||receipt.maxCpuMs>10)issues.push('CPU');
          else costs.push(receipt.maxCpuMs);
          if(runtime&&receipt.digestMatches!==true)issues.push('asset integrity');
        }
        if(!negative&&!issues.length)(runtime?observedAssets:seen).add(runtime?path:id);
      }
      if(issues.length)failures.push({trace:i,index:j,id,issues});
    }
  }
  const verified=new Set(actions.filter(a=>a.asserted===true&&a.release===release&&a.generation===generation).map(a=>a.site));
  const dependenciesSeen=new Set();
  for(const row of backend){
    if(internal.has(row.path)&&row.generation===generation&&row.release===release&&row.role==='CATALOGUE'&&
       row.contract===true&&row.status===200&&Number.isFinite(row.maxCpuMs)&&row.maxCpuMs>=0&&
       row.maxCpuMs<=10&&row.fallback===false){
      costs.push(row.maxCpuMs);
      dependenciesSeen.add(row.path);
    }else failures.push('invalid catalogue receipt');
  }
  const missing={backend:catalog.calls.filter(c=>c.binding==='CATALOGUE'&&!dependenciesSeen.has(c.url)).map(c=>c.url),
    routes:catalog.items.filter(id=>!seen.has(id)),actions:catalog.actions.filter(id=>!verified.has(id)),
    assets:unique(assets).filter(path=>!observedAssets.has(path))};
  return {passed:!!catalog.items.length&&!!traces.length&&!failures.length&&Object.values(missing).every(list=>!list.length),
    catalog,missing,failures,maxCpuMs:costs.length?costs.reduce((a,b)=>Math.max(a,b)):null};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const read=path=>JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,''));
  const inventory=read('output/acceptance/routes.json');
  const report=await assess(inventory,read(process.argv[2]));
  console.log(JSON.stringify(report,null,2));
  if(!report.passed)process.exitCode=1;
}
