import {readFileSync,writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {buildPanelOrigin} from '../edge/build-panel-origin.mjs';
import {verifyPublicBytes} from '../publication/public-build-credentials.mjs';

let stage=10;
try{
  const {release,pin,esbuildModule}=JSON.parse(readFileSync(0,'utf8'));
  const {origin,generation,runtime,expiresAt:expires}=release;
  stage=11;
  const {build:bundle}=await import(pathToFileURL(esbuildModule).href);
  // Increase only the offline list read budget. The deployed public
  // origin retains its five second timeout.
  const build=options=>{
    if(options.platform!=='node')return bundle(options);
    const extensions=options.plugins??[];
    return bundle({...options,plugins:[...extensions,{name:'offline-public-reader',setup(ctx){
      ctx.onLoad({filter:/panel-public\.mjs$/},({path})=>{
        const source=readFileSync(path,'utf8');
        const marker='PUBLIC_SUPABASE_FETCH_TIMEOUT_MS=5000';
        if(!source.includes(marker))throw Error('Public timeout declaration changed');
        return {contents:source.replace(marker,'PUBLIC_SUPABASE_FETCH_TIMEOUT_MS=25000'),loader:'js'};
      });
    }}]});
  };
  stage=12;
  const bytes=await buildPanelOrigin({build,manifest:{origin,generation,runtime,expires},
    release,pin,privateApplication:true,prepareLists:true});
  stage=13;
  verifyPublicBytes(bytes,[process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY]);
  stage=14;
  writeFileSync(3,bytes);
 }catch(error){
  process.exitCode=error?.errors?.length?15:error?.message==='No current managed projection'?16:stage;
}
