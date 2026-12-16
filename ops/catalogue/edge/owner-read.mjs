import {collectLibraryStats,libraryColumns} from '../../../src/lib/services/library-statistics.mjs';
// Private binding only. The normal application owns refresh, chunked cookies,
// legacy profiles, large lists, administration, writes and unsupported inputs.
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const headers={'cache-control':'private, no-store, max-age=0','cdn-cache-control':'no-store',
  'cloudflare-cdn-cache-control':'no-store','vercel-cdn-cache-control':'no-store',
  'vary':'Cookie','x-content-type-options':'nosniff','x-robots-tag':'noindex'};
function session(header,key,now) {
  if(!header || header.length>8192)return;
  const cookies=header.split(';').map(v=>v.trim()).filter(v=>v.startsWith(key+'=')||v.startsWith(key+'.'));
  if(cookies.length!==1||!cookies[0].startsWith(key+'=base64-'))return;
  try {
    const value=cookies[0].slice(key.length+8).replace(/-/g,'+').replace(/_/g,'/');
    const data=JSON.parse(atob(value));
    // Expiration here only selects the fallback. Auth verifies the token.
    if(Number.isSafeInteger(data.expires_at)&&data.expires_at>now/1000+120 &&
       typeof data.access_token==='string'&&/^[\w-]+\.[\w-]+\.[\w-]+$/.test(data.access_token))
      return data.access_token;
  }catch { return; }
}

export function ownerRead({origin,publishableKey,columns,project,libraryStats=false,aggregateStats=false,send=fetch,clock=Date.now}) {
  if(!/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(origin)||
     !/^sb_publishable_[\w-]+$/.test(publishableKey))throw Error('Invalid public Supabase configuration');
  const key='sb-'+new URL(origin).hostname.split('.')[0]+'-auth-token';
  return async request=>{
    const url=new URL(request.url);
    const slug=url.pathname.match(/^\/api\/lists\/([a-z0-9_-]{1,150})$/i)?.[1];
    const head=request.method==='HEAD';
    const stats=libraryStats && url.pathname==='/api/library/stats' && !url.search && !head;
    if((!stats && (!slug || url.search!=='?scope=mine')) || !head&&request.method!=='GET'||url.origin!=='https://www.verdict.games'||
       ['authorization','proxy-authorization','next-action','range','origin',
       'x-http-method-override','x-verdict-publication-projection'].some(k=>request.headers.has(k)))return null;
    const token=session(request.headers.get('cookie'),key,clock());
    if(!token)return null;
    const reply=(status,body)=>new Response(head?null:JSON.stringify(body),{status,
      headers:head?headers:{...headers,'content-type':'application/json; charset=utf-8'}});
    const deadline=AbortSignal.timeout(10000);
    const read=async (path,exact=false)=>{
      const r=await send(origin+path,{method:'GET',redirect:'manual',cache:'no-store',signal:deadline,
        headers:{...(exact?{prefer:'count=exact'}:{}),apikey:publishableKey,authorization:'Bearer '+token,accept:'application/json'}});
      if(path==='/auth/v1/user' && [401,403].includes(r.status))return null;
      if(r.status!==200 && !(exact && r.status===206))throw Error('Private read unavailable');
      if(exact){
        const rows=await r.json();
        const range=r.headers.get('content-range')?.split('/');
        if(range?.length!==2||!/^\d+$/.test(range[1])||range[0]!== (rows.length?'0-'+(rows.length-1):'*'))
          throw Error('Missing library count');
        const count=Number(range[1]);
        if(r.status===206 && count<=rows.length)throw Error('Inconsistent partial library');
        return {rows,count};
      }
      return r.json();
    };
    try {
      const verified=await read('/auth/v1/user');
      if(!uuid.test(verified?.id)||verified.is_anonymous===true)return null;
      const owner=await read('/rest/v1/rpc/auth_profile_id');
      if(!uuid.test(owner))return null;
      if(stats && aggregateStats){
        const result=await read('/rest/v1/rpc/my_library_summary_v1');
        if(result?.owner!==owner)throw Error('Invalid library owner');
        const {total,wishlist,playing,completed,paused,dropped,totalHours,averageRating,genreBreakdown}=result;
        const count=n=>Number.isSafeInteger(n)&&n>=0;
        if(![total,wishlist,playing,completed,paused,dropped,averageRating].every(count)||
           wishlist+playing+completed+paused+dropped!==total||averageRating>100||
           !Number.isFinite(totalHours)||!genreBreakdown||typeof genreBreakdown!=='object'||
           Array.isArray(genreBreakdown)||!Object.values(genreBreakdown).every(n=>count(n)&&n>0))
          throw Error('Invalid library summary');
        return reply(200,{success:true,data:{total,wishlist,playing,completed,paused,dropped,
          totalHours,averageRating,genreBreakdown}});
      }
      if(stats){
        const data=await collectLibraryStats(owner,(_,limit)=>read('/rest/v1/user_games?'+
          new URLSearchParams({select:libraryColumns,user_id:'eq.'+owner,order:'game_id.asc',limit:String(limit)}),true),true);
        return data===null?null:reply(200,{success:true,data});
      }
      const select=head?'id,slug,owner_id':'*,membership:list_items(count),entries:list_items(id,position,game_id,game:games('+columns+'))';
      const p=new URLSearchParams({select,slug:'eq.'+slug,owner_id:'eq.'+owner,limit:'2'});
      if(!head)p.set('entries.limit','40');
      const lists=await read('/rest/v1/lists?'+p);
      if(!Array.isArray(lists)||lists.length>1)throw Error('Unexpected ownership response');
      if(!lists.length)return reply(404,{success:false,error:'List not found.'});
      const [list]=lists;
      if(!uuid.test(list?.id)||list.slug!==slug||list.owner_id!==owner)throw Error('Invalid owner');
      if(head)return reply(204);
      if(list.is_system_managed||!Array.isArray(list.entries)||list.entries.length>40||
         list.membership?.length!==1||list.membership[0].count!==list.entries.length)return null;
      const ids=new Set();
      for(const item of list.entries) {
        if(!uuid.test(item.id)||ids.has(item.id)||!Number.isInteger(item.position)||!uuid.test(item.game_id)||
            item.game!==null&&item.game?.id!==item.game_id)throw Error('Invalid entry');
        ids.add(item.id);
      }
      const data=await project(list);
      return data===null?null:reply(200,{success:true,data});
    }catch {
      return reply(503,{success:false,error:stats?'Library statistics are temporarily unavailable. Please retry.':'List data temporarily unavailable'});
    }
  };
}
