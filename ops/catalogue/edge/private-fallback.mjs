const marker='x-verdict-private-application';
const host='https://www.verdict.games';
const deny=()=>new Response(null,{status:503,headers:{'cache-control':'private, no-store','cdn-cache-control':'no-store'}});
const locked=response=>{
  const out=new Response(response.body,response);
  for(const name of ['cache-control','cdn-cache-control','cloudflare-cdn-cache-control'])
    out.headers.set(name,'private, no-store');
  return out;
};

// The gateway and signed-origin checks run before this hop. The private
// application still owns authentication, authorization and request validation.
export function privateFallback(pin,generation,application){
  if(![pin,generation].every(s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s)))throw Error('Invalid private fallback pin');
  const identity=pin+':'+generation;
  return {async fetch(request,env,ctx){
    if(new URL(request.url).origin!==host||env.RELEASE_PIN!==pin||
      env.PUBLIC_CATALOGUE_GENERATION!==generation)return deny();
    try{
      const forwarded=new Request(request,{redirect:'manual'});
      if(application){
        if(request.headers.get(marker)!==identity)return deny();
        forwarded.headers.delete(marker);
        const out=locked(await application.fetch(forwarded,env,ctx));
        out.headers.set(marker,identity);
        return out;
      }
      if(request.headers.has(marker)||!env.PRIVATE_APPLICATION||env.SUPABASE_SERVICE_ROLE_KEY)return deny();
      forwarded.headers.set(marker,identity);
      const result=await env.PRIVATE_APPLICATION.fetch(forwarded);
      if(result.headers.get(marker)!==identity){
        await result.body?.cancel();
        return deny();
      }
      const out=locked(result);
      out.headers.delete(marker);
      return out;
    }catch{return deny()}
  }};
}
