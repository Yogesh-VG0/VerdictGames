const host='https://www.verdict.games';
const noStore={'cache-control':'private, no-store','cdn-cache-control':'no-store',
  'cloudflare-cdn-cache-control':'no-store','vercel-cdn-cache-control':'no-store'};
const unavailable=()=>Response.json({success:false,error:'Collections are temporarily unavailable. Please retry.'},
  {status:503,headers:noStore});

// The standard public lists handler reads with the anonymous database role.
// Never pass cookies or credentials to the public-only adapter. Session reads
// and editorial evidence requiring the server client remain in the full app.
export function publicLists(manifest,signed,parse,read){
  const inventory=new Map(manifest.listInventory);
  const visible=game=>inventory.has(game.id)&&inventory.get(game.id)===game.slug;
  const probe=host+manifest.runtime[0];
  return async (request,env,ctx)=>{
    const url=new URL(request.url);
    const params=url.searchParams;
    if(url.origin!==host||url.pathname!=='/api/lists'||request.method!=='GET'||
        (params.get('scope')||'public')!=='public'||
        ['next-action','x-http-method-override','x-verdict-publication-projection'].some(k=>request.headers.has(k)))
      return signed.fetch(request,env,ctx);
    const permits=async()=>{
      const result=await signed.fetch(new Request(probe,{method:'HEAD',redirect:'manual'}),env,ctx);
      return result.status===200&&result.headers.get('x-verdict-generation')===manifest.generation;
    };
    let response;
    try{
      if(!await permits())return unavailable();
      const needServer=params.get('kind')!=='community'&&
        (env.SUPABASE_SERVICE_ROLE_KEY||process.env.SUPABASE_SERVICE_ROLE_KEY);
      const filters=parse(params);
      if(filters.error)return Response.json({success:false,error:filters.error},{status:400,headers:noStore});
      if(needServer||!inventory.size){
        response=await signed.fetch(request,env,ctx);
      }else{
        const {page,owner,kind,summaryView}=filters;
        const result=await read(page,owner,kind,visible);
        response=Response.json({success:true,data:summaryView?result:result.items});
      }
      if(![200,400,503].includes(response.status)||response.headers.has('set-cookie')||
         !/^application\/json(?:;|$)/i.test(response.headers.get('content-type')??'')||!await permits()){
        await response.body?.cancel();
        return unavailable();
      }
      const out=new Response(response.body,response);
      for(const [key,value] of Object.entries(noStore))out.headers.set(key,value);
      return out;
    }catch{
      await response?.body?.cancel().catch(()=>{});
      return unavailable();
    }
  };
}
