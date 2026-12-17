// Public GETs only. Private reviews (including voting state) always use the
// authenticated application. Call inside pinnedService, behind gateway limits.
const unavailable=(status=503)=>Response.json({success:false,error:'Game section unavailable'},
  {status,headers:{'cache-control':'private, no-store','cdn-cache-control':'no-store'}});
const path=/^\/api\/games\/([a-z0-9-]{1,100})\/(achievements|editorial|news|related|reviews|steam-reviews|system-requirements)$/;
export function gamePanels(origin, handlers, fallback){
  const check=async slug=>{
    if(!/^[a-z0-9-]{1,100}$/.test(slug))return 503;
    const result=await origin(new Request('https://www.verdict.games/game/'+slug,{method:'HEAD',redirect:'manual'}));
    return result.status===200?200:result.status===404?404:503;
  };
  return {async fetch(request,env,ctx){
    const url=new URL(request.url),match=path.exec(url.pathname);
    if(url.origin!=='https://www.verdict.games'||!match||request.method!=='GET')
      return fallback.fetch(request,env,ctx);
    const [,slug,kind]=match;
    try{
      const before=await check(slug);
      if(before!==200)return unavailable(before);
      const personal=['cookie','authorization','proxy-authorization'].some(k=>request.headers.has(k));
      let response;
      if(personal&&kind==='reviews'&&url.searchParams.get('public')!=='1'){
        response=await fallback.fetch(request,env,ctx);
      }else{
        if(kind==='reviews')url.searchParams.set('public','1');
        const clean=Object.assign(new Request(url,{signal:request.signal}),{nextUrl:url});
        response=await handlers[kind](clean,{params:Promise.resolve({slug})});
        if(response.headers.has('set-cookie')||response.status>=300&&response.status<400){
          await response.body?.cancel();
          return unavailable();
        }
      }
      if(kind==='related'&&response.ok){
        const payload=await response.json();
        if(!payload?.success||!Array.isArray(payload.data)||payload.data.length>12)return unavailable();
        const results=await Promise.all(payload.data.map(game=>check(game.slug)));
        if(results.some(code=>code!==200))return unavailable();
        response=Response.json(payload,{headers:response.headers});
      }
      const after=await check(slug);
      if(after!==200){await response.body?.cancel();return unavailable(after)}
      const out=new Response(response.body,response);
      for(const key of ['cache-control','cdn-cache-control','cloudflare-cdn-cache-control','vercel-cdn-cache-control'])
        out.headers.set(key,'private, no-store');
      return out;
    }catch{return unavailable()}
  }};
}
