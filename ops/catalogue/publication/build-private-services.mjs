import {frozenRoleProof} from './frozen-windows.mjs';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../../../',import.meta.url));
const digest=b=>createHash('sha256').update(b).digest('hex');

export async function buildPrivateServices({build,parts,owner,generation,pin,now=Date.now(),frozen}) {
  assert.match(pin,/^[0-9a-f]{64}$/);
  assert.match(generation,/^[0-9a-f]{64}$/);
  assert.ok(Number.isSafeInteger(owner.issued)&&Number.isSafeInteger(owner.expires)&&
    owner.generation===generation&&(frozen?frozen.windows.at(-1).expires>now:owner.issued<=now&&now<owner.expires)&&owner.expires-owner.issued<=300000);
  const services={};
  for(const role of ['OWNER','SEARCH','EXPLORE']){
    const partition=role==='SEARCH'?'search':'genre';
    const data=role==='OWNER'?owner:parts[partition].value;
    const raw=JSON.stringify(data), hash=digest(raw);
    if(role!=='OWNER')assert.ok(data.generation===generation && data.partition===partition &&
      data.issued===owner.issued && data.expires===owner.expires && parts[partition].pin===hash);
    const [factory,mod]=role==='OWNER'?['preparedOwner','owner-prepared']:['privateQueryService','private-query-service'];
    const proof=frozen&&frozenRoleProof(frozen,role,data);
    const args=proof ? `frozenService(${factory},JSON.parse(${JSON.stringify(raw)}),${JSON.stringify(proof)},'${role}')`
      : `${factory}(JSON.parse(${JSON.stringify(raw)}),'${hash}')`;
    const contents=`import {pinnedService} from './ops/catalogue/edge/application-router.mjs';
      import {frozenService} from './ops/catalogue/edge/frozen-service.mjs';
      import {${factory}} from './ops/catalogue/edge/${mod}.mjs';
      export default pinnedService('${pin}','${role}',${args});`;
    const result=await build({stdin:{contents,resolveDir:root},bundle:true,format:'esm',platform:'browser',
      minify:true,write:false});
    const bytes=result.outputFiles[0].contents;
    const compressedBytes=gzipSync(bytes).length;
    assert.ok(compressedBytes<=3145728,role+' exceeds the compressed worker limit');
    services[role]={bytes,compressedBytes,bundleHash:digest(bytes),pin:hash,
      bindings:{...(proof?{FROZEN_LEASE_PIN:proof.pin,READ_ADMISSION_GENERATION:generation,SHELL_GROUP_VISIBILITY:'1'}:{}),RELEASE_PIN:pin,PUBLIC_CATALOGUE_GENERATION:generation,...(role==='OWNER'?
        {OWNER_CARD_PIN:hash,OWNER_READ_ENABLED:'1'}:
        {QUERY_PACK_PIN:hash,READ_ADMISSION_GENERATION:generation,SHELL_GROUP_VISIBILITY:'1'})}};
  }
  return services;
}
