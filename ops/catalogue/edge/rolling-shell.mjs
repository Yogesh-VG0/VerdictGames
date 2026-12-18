import {hashShell,publicShell} from './public-shell.mjs';

const hash=doc=>hashShell(new TextEncoder().encode(JSON.stringify(doc)));
const unavailable=()=>new Response(null,{status:503,headers:{
  'cache-control':'private, no-store','cdn-cache-control':'no-store','x-robots-tag':'noindex'
}});

// Compile a fixed release identity. The only mutable inputs are same-source
// manifests obtained from the protected publication object. No request field
// is forwarded to this object, including for signed-in visitors.
export function rollingShell({lane,source,lease,authority}) {
  if(!['successor','recovery'].includes(lane)||
     ![source.generation,source.build,source.revision,lease].every(v=>/^[a-f0-9]{64}$/.test(v))||
     !Number.isSafeInteger(source.certificateExpires)||!Number.isSafeInteger(source.epoch)||source.epoch<0||
     !/^[a-z0-9-]{1,64}$/.test(authority))throw Error('Invalid deployment identity');
  return {async fetch(request,env) {
    try {
      const bound=()=>env.SHELL_GROUP_VISIBILITY==='1'&&env.FROZEN_LEASE_PIN===lease&&
        env.PUBLIC_CATALOGUE_GENERATION===source.generation&&env.READ_ADMISSION_GENERATION===source.generation&&
        env.APP_BUILD===source.build&&Date.now()<source.certificateExpires;
      if(!bound())return unavailable();
      const privateStore=env.RENEWALS.getByName(authority);
      const {application,catalogue,receipt}=await privateStore.current(lane);
      const valid=()=>bound()&&application.issued<=Date.now()&&catalogue.issued<=Date.now()&&
        Math.min(application.expires,catalogue.expires)>Date.now();
      if(!valid()||!['generation','build','epoch','revision','certificateExpires','ownerCards']
            .every(k=>source[k]===receipt.source[k])||
         application.generation!==source.build||catalogue.generation!==source.generation||
         catalogue.expires>source.certificateExpires||
         application.expires!==receipt.application.expires||catalogue.expires!==receipt.catalogue.expires||
         !/^[a-f0-9]{64}$/.test(receipt.queries)||
         await hash(application)!==receipt.application.pin||await hash(catalogue)!==receipt.catalogue.pin||
         !valid())return unavailable();
      const store={async fetch(req){
        const url=new URL(req.url);
        if(req.method!=='GET'||url.origin!=='https://private.invalid'||url.search||
           !/^\/[a-f0-9]{64}$/.test(url.pathname))return unavailable();
        const bytes=await privateStore.page(lane,url.pathname.slice(1));
        return new Response(bytes,{headers:{'content-length':String(bytes.length)}});
      }};
      const scoped=Object.create(env,{
        SHELL_BYTES:{value:store},
        APP_SHELL_MANIFEST:{value:receipt.application.pin},
        PUBLIC_SHELL_MANIFEST:{value:receipt.catalogue.pin}
      });
      const response=await publicShell(catalogue,application).fetch(request,scoped);
      if(!valid()){await response.body?.cancel();return unavailable()}
      return response;
    }catch{return unavailable()}
  }};
}
