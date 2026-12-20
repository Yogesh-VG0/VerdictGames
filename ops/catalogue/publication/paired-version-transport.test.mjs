import {test} from 'node:test';
import assert from 'node:assert/strict';
import {admissionBindings,uploadInactiveVersion,pairedModule} from './paired-version-transport.mjs';

test('admission keeps the live generation while binding a distinct recovery and successor',()=>{
  const active={generation:'a'.repeat(64),expiresAt:100,epoch:4};
  const successor={generation:'b'.repeat(64),expiresAt:200,epoch:4};
  const candidate={active,successor,servingRollback:{release:{...successor,generation:'c'.repeat(64)}}};
  const vars={SHELL_GROUP_VISIBILITY:'1',SHELL_METERED_PROBES:'1',ADMISSION_PREVIOUS_GENERATION:'d'.repeat(64),
    ADMISSION_PREVIOUS_EXPIRES:'80',ADMISSION_RECOVERY_GENERATION:'e'.repeat(64),ADMISSION_PAIR_EXPIRES:'100',
    PUBLIC_CATALOGUE_GENERATION:active.generation,READ_ADMISSION_GENERATION:active.generation};
  const local={name:'LOCAL',class_name:'CatalogueReadAdmission',type:'durable_object_namespace',namespace_id:'immutable'};
  const current={resources:{bindings:[local,...Object.entries(vars).map(([name,text])=>({name,text,type:'plain_text'}))]}};
  const run=()=>admissionBindings({current,candidate});
  const {expected,upload}=run();
  assert.deepEqual(expected[0],local);
  assert.deepEqual(upload[0],{type:'inherit',name:'LOCAL'});
  assert.equal(expected.find(b=>b.name==='ADMISSION_PREVIOUS_GENERATION').text,active.generation);
  assert.equal(expected.find(b=>b.name==='ADMISSION_RECOVERY_GENERATION').text,candidate.servingRollback.release.generation);
  successor.epoch++;
  assert.throws(run);
  successor.epoch--;
  candidate.servingRollback.release.generation=successor.generation;
  assert.throws(run);
  assert.throws(()=>pairedModule({sample:true},'successor'));
});

test('inactive upload allows one version only and refuses a changed current deployment',async()=>{
  const baseline='11111111-1111-4111-8111-111111111111';
  const id='22222222-2222-4222-8222-222222222222';
  let drift=false,posts=0;
  const name='verdictgames-shared-catalogue-admission';
  const run=()=>uploadInactiveVersion({name,baseline,bindings:[],bytes:Buffer.from('example'),
    compatibility:{date:'2026-11-30'},guard:async()=>{},record:async()=>{},
    read:async path=>path.endsWith('deployments')?{deployments:[{versions:[{version_id:drift?id:baseline,percentage:100}]}]}:
      {id,resources:{script:{etag:'0'.repeat(64)}}},
    post:async path=>{assert.equal(path,name+'/versions?bindings_inherit=strict');posts++;return {id};}});
  assert.equal((await run()).id,id);
  drift=true;
  await assert.rejects(run());
  assert.equal(posts,1);
});
