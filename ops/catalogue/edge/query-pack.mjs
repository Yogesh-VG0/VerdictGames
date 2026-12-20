import {parseDiscoveryBrowse} from './discovery-browse.mjs';
import { shellWindow } from './read-admission.mjs';
import {slugify} from '../../../src/lib/utils/slug-format.mjs';
// Linked into the private, version-pinned Worker at build time. No client
// supplies the index, ranking function, or visibility capability.
function locate(starts, position) {
  let low=0,high=starts.length;
  while(low+1<high) {
    const mid=(low+high)>>>1;
    if(starts[mid]<=position) low=mid;
    else high=mid;
  }
  return low;
}
function readCandidate([raw]) {
  const [index,id,title,franchise,developer,publisher,steam_app_id,current_players,verdict_score,
    score,review_count,confidence,release_date,cover_image]=JSON.parse(raw);
  return {index,id,title,franchise,developer,publisher,steam_app_id,current_players,verdict_score,
    score,review_count,confidence,release_date,cover_image};
}
function cardBytes(pack,index) {
  const [,shape,raw]=pack.records[index];
  const fields=pack.shapes[shape], values=JSON.parse(raw);
  if(fields.length!==values.length)throw Error('Incomplete card');
  const card=Object.create(null);
  for(let i=0;i<fields.length;i++)card[fields[i]]=values[i];
  return JSON.stringify(card);
}
function select(pack,state,rank,rankPrepared) {
  const q=state.query.toLowerCase();
  if(q.length<2 || q.length>100 || /[\u0000-\u001f%_]/.test(q) || q==='counter strike 2') return null;
  // A slug can be an exact match even if it occurs only as part of another
  // field. Include every exact slug rather than inferring it from text.
  const lists=state.facets.map(key=>pack.postings[key]);
  if(lists.some(x=>!x)) return null;
  const slug=slugify(q);
  const match=/^[a-z0-9-]{2,100}$/.test(slug) ? pack.slugs.indexOf(slug) : -1;
  const found=[];
  let matched=0;
  const smallest=lists.reduce((best,list)=>!best||list.length<best.length?list:best,null);
  const eligible=index=>lists.every(list=>list[locate(list,index)]===index);
  // Postings use the same order as the SQL cohort. For a selective facet,
  // inspect only its candidates, keeping hidden SQL slots in the count.
  if(smallest && smallest.length<=150) {
    for(const index of smallest) {
      if(!eligible(index))continue;
      if(index!==match && !pack.words.slice(pack.offsets[index],pack.offsets[index+1]).includes(q))continue;
      matched++;
      if(pack.records[index])found.push(index);
    }
  } else {
    let extra=match<0?undefined:match;
    let start=0;
    while(matched<150) {
      const pos=pack.words.indexOf(q,start);
      if(pos<0 && extra===undefined) break;
      let index=pos<0?Infinity:locate(pack.offsets,pos);
      if(extra!==undefined && extra<=index) {
        index=extra;
        extra=undefined;
      }
      start=pack.offsets[index+1]??pack.words.length;
      if(eligible(index)) {
        matched++;
        if(pack.records[index]) found.push(index);
      }
    }
  }
  // Preserve the main application's broad-query notice and external preview fallback.
  if(!found.length && !state.facets.length && state.page===1) return null;
  let rows;
  if(pack.compact) {
    if(!rankPrepared) throw Error('Missing prepared ranker');
    const independent=[],ambiguous=[];
    for(const index of found) {
      const record=pack.records[index];
      if(record[0]===null) independent.push(index);
      else ambiguous.push(readCandidate(record));
    }
    if(ambiguous.length) {
      for(const row of rank(ambiguous,state.query,pack.issued)) independent.push(row.index);
    }
    rows=rankPrepared(independent.map(index=>{
      const [ordinal,terms]=pack.prepared[index];
      const start=pack.offsets[index];
      return {index,ordinal,terms,title:pack.words.slice(start,pack.words.indexOf('\0',start))};
    }),state.query);
  } else {
    rows=rank(found.map(index=>readCandidate(pack.records[index])),state.query,pack.issued);
  }
  const offset=(state.page-1)*25;
  return {items:rows.slice(offset,offset+25).map(row=>cardBytes(pack,row.index)),page:state.page,
    total:rows.length,pageSize:25,hasMore:offset+25<rows.length,totalIsExact:matched<150,
    ...(matched===150?{notice:'Results are from a bounded catalogue selection. Use filters to narrow the search.'}:{})};
}
function explore(pack,state) {
  const scope=pack.scopes[JSON.stringify([state.genre,state.platform,state.sort])];
  if(!scope) return null;
  const {page,pageSize}=state;
  const offset=(page-1)*pageSize;
  return {items:scope.order.slice(offset,offset+pageSize).map(i=>pack.items[i]),page,pageSize,
    count:scope.order.length,hasNext:offset+pageSize<scope.order.length,source:'catalogue',
    degraded:false,definition:scope.definition,fetchedAt:scope.fetchedAt};
}
export function queryBytes(pack,state,rank,rankPrepared) {
  if (!state || !Number.isSafeInteger(state.page) || state.page<1 || state.page>250 ||
      !Number.isSafeInteger(state.pageSize) || state.pageSize<1 || state.pageSize>40) return null;
  if(pack.partition && pack.partition!==state.kind)return null;
  const data=state.kind==='search'?select(pack,state,rank,rankPrepared):state.kind==='genre'?explore(pack,state):null;
  if(!data) return null;
  const {items,...rest}=data;
  return '{"success":true,"data":{'+JSON.stringify(rest).slice(1,-1)+',"items":['+items.join(',')+']}}';
}



async function rankedBytes(pack,state) {
  const {order,masks}=pack.ranked;
  const {filters,page,rank}=state;
  const token=async (n,offset)=>{
    const scope=JSON.stringify([pack.generation,filters,n,offset]);
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(scope));
    return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
  };
  if(page>1 && (rank>=order.length || state.generation!==await token(page,rank)))throw Error('Changed Browse scope');
  const groups=filters.map(([kind,...keys])=>keys.map(key=>atob(masks[kind+'='+key]??'')));
  const items=[];
  let through,more=false;
  for(let i=rank;i<order.length;i++){
    if(!groups.every(options=>options.some(bits=>bits.charCodeAt(i>>3)&(1<<(i&7)))))continue;
    if(items.length===25){more=true;break}
    items.push(cardBytes(pack,order[i]));
    through=i+1;
  }
  const data={page,pageSize:25,total:items.length,totalIsExact:false,hasMore:more,
    ...(more&&{nextCursor:await token(page+1,through)+'.'+through})};
  return '{"success":true,"data":{'+JSON.stringify(data).slice(1,-1)+',"items":['+items.join(',')+']}}';
}

const allowed=['mode','minReviews','after','q','platform','genre','year','monetization','page','sort'];
function parse(url,normalize) {
  const p=url.searchParams;
  const search=url.pathname==='/api/search';
  if(!search && url.pathname!=='/api/rawg/lists') return null;
  const keys=search?allowed:['type','page','pageSize','genre','sort','platform'];
  if(url.search.length>512 || [...p.keys()].some(k=>!keys.includes(k)||p.getAll(k).length!==1))return null;
  const page=Number(p.get('page')??1);
  if(!search) {
    if(p.get('type')!=='genre') return null;
    return {kind:'genre',genre:p.get('genre')??'action',platform:p.get('platform')??'',
      sort:p.get('sort')==='popular'?'default':p.get('sort')??'default',page,pageSize:Number(p.get('pageSize')??20)};
  }
  if(['Android','iOS'].includes(p.get('platform')))return null;
  const state=normalize(p);
  if(state?.sort==='catalogue-rank' && !state.discoveryError && state.page===page){
    return parseDiscoveryBrowse(new URLSearchParams({...Object.fromEntries(p),sort:'catalogue-rank'}));
  }
  if(['mode','minReviews','after'].some(k=>p.has(k)))return null;
  if(!state || state.sort!=='relevance'||state.page!==page || page>100 || state.discoveryError)return null;
  const facets=[];
  for(const k of ['platform','genre','year','monetization']) {
    if(p.has(k) && p.get(k)!==String(state[k]))return null;
    if(state[k] && state[k]!=='All') facets.push(k+'='+state[k]);
  }
  return {kind:'search',query:state.query,page,pageSize:25,facets};
}

// No cache of admission or visibility. No fallback after a fence failure.
// The pack and its pin are linked inside the same immutable Worker version.
export function preparedQueries({pack,pin,normalize,rank,rankPrepared,fallback,clock=Date.now}) {
  if(!/^[a-f0-9]{64}$/.test(pin) || !/^[a-f0-9]{64}$/.test(pack.generation) ||
      !Number.isSafeInteger(pack.issued)||!Number.isSafeInteger(pack.expires)||
      pack.expires<=pack.issued||pack.expires-pack.issued>300000) throw Error('Invalid query lease');
  const headers={'cache-control':'private, no-store','cdn-cache-control':'no-store',
    'x-content-type-options':'nosniff','x-robots-tag':'noindex'};
  const denied=()=>new Response(null,{status:503,headers});
  return {async fetch(request,env) {
    const url=new URL(request.url);
    if(request.method!=='GET'||url.origin!=='https://www.verdict.games' ||
       ['authorization','cookie','proxy-authorization','range','if-none-match','if-modified-since','rsc',
        'next-action','x-verdict-publication-projection','x-http-method-override','origin'].some(h=>request.headers.has(h)) ||
       !(request.headers.get('accept') ?? '*/*').split(',').some(x=>['*/*','application/json'].includes(x.trim())))
      return fallback.fetch(request,env);
    const state=parse(url,normalize);
    if(!state) return fallback.fetch(request,env);
    const fresh=()=>env.QUERY_PACK_PIN===pin && env.PUBLIC_CATALOGUE_GENERATION===pack.generation &&
      env.READ_ADMISSION_GENERATION===pack.generation && clock()>=pack.issued && clock()<pack.expires;
    try {
      const window=shellWindow(clock());
      if(!window||!fresh()||env.SHELL_GROUP_VISIBILITY!=='1')return denied();
      const body=state.kind==='discovery' ? await rankedBytes(pack,state) : queryBytes(pack,state,rank,rankPrepared);
      if(body===null) return fallback.fetch(request,env);
      if(await env.READ_ADMISSION.getByName('catalogue-r4-projection').confirmShell(pack.generation,window.start)!==true
          || !fresh() || clock()>=window.deadline) return denied();
      return new Response(body,{headers:{...headers,'content-type':'application/json; charset=utf-8'}});
    } catch {return denied()}
  }};
}
