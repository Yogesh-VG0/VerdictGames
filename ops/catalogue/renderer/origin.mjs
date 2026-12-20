import {readFileSync,writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {buildPanelOrigin} from '../edge/build-panel-origin.mjs';
import {verifyPublicBytes} from '../publication/public-build-credentials.mjs';

try{
  const {release,pin,esbuildModule}=JSON.parse(readFileSync(0,'utf8'));
  const {origin,generation,runtime,expiresAt:expires}=release;
  const {build}=await import(pathToFileURL(esbuildModule).href);
  const bytes=await buildPanelOrigin({build,manifest:{origin,generation,runtime,expires},
    release,pin,privateApplication:true,prepareLists:true});
  verifyPublicBytes(bytes,[process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY]);
  writeFileSync(3,bytes);
}catch{
  process.exitCode=1;
}
