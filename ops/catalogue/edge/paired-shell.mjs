import {publicShell} from './public-shell.mjs';

const deny=()=>new Response(null,{status:503,headers:{'cache-control':'private, no-store',
  'cdn-cache-control':'no-store','x-robots-tag':'noindex'}});

// The windows and manifest hashes are embedded by the protected build.
// Never change an issuance timestamp or re-sign bytes while serving.
export function pairedShell(application,windows,root,lease,certificateExpires){
  const first=windows[0].manifest.issued;
  let selected,handler,documents;
  return {async fetch(request,env){
    try{
      const index=Math.min(windows.length-1,Math.floor((Date.now()-first)/180000));
      if(index<0)return deny();
      const {manifest,pin}=windows[index];
      const boundRelease=()=>env.SHELL_FIRST_ISSUED===String(first)&&
        env.SHELL_LAST_EXPIRES===String(windows.at(-1).manifest.expires)&&
        env.PUBLIC_SHELL_MANIFEST===root&&env.FROZEN_LEASE_PIN===lease&&
        env.PUBLIC_CATALOGUE_GENERATION===manifest.generation&&env.READ_ADMISSION_GENERATION===manifest.generation&&
        env.SHELL_GROUP_VISIBILITY==='1'&&Date.now()>=manifest.issued;
      // Only self-contained public documents have a lifetime independent
      // of game feeds. Let the application verifier enforce its own hash,
      // deadline and request rules without an APP forwarding path.
      if(Date.now()>=manifest.expires && index===windows.length-1 &&
         Number.isSafeInteger(certificateExpires) && boundRelease() && Date.now()<certificateExpires &&
         /^https:\/\/www\.verdict\.games\/(about|terms|privacy)$/.test(request.url)){
        documents??=publicShell(application);
        const result=await documents.fetch(request,Object.create(env,{APP:{value:undefined}}));
        if(!boundRelease()||Date.now()>=certificateExpires||result.status!==200){
          await result.body?.cancel();
          return deny();
        }
        return result;
      }
      const valid=()=>boundRelease()&&Date.now()<manifest.expires;
      if(!valid())return deny();
      if(index!==selected){
        handler=publicShell(manifest,application);
        selected=index;
      }
      const bound=Object.create(env,{PUBLIC_SHELL_MANIFEST:{value:pin}});
      const result=await handler.fetch(request,bound);
      if(!valid()){await result.body?.cancel();return deny()}
      if(result.status===200 && request.method==='GET' && new URL(request.url).pathname==='/'){
        const response=new Response(result.body,result);
        response.headers.set('X-Verdict-Pages-Until',env.SHELL_LAST_EXPIRES);
        return response;
      }
      return result;
    }catch{return deny()}
  }};
}
