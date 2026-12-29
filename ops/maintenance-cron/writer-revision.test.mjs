import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolveWriter,checkWriter} from './writer-revision.mjs';
import {vercelRotation} from './vercel-rotation.mjs';
const approved='a'.repeat(40), head='b'.repeat(40);
const env={
  GITHUB_REPOSITORY:'Yogesh-VG0/VerdictGames',GITHUB_ACTIONS:'true',GITHUB_REF:'refs/heads/main',
  GITHUB_WORKFLOW_REF:'Yogesh-VG0/VerdictGames/.github/workflows/scheduled-maintenance.yml@refs/heads/main',
  GITHUB_SHA:head, CATALOGUE_VERCEL_ROTATION:approved+':abcdefgh.js',VERDICT_VERCEL_HOME_CHUNK:'abcdefgh.js',
  CATALOGUE_ROTATION_CAPACITY:'full-v2',CATALOGUE_SCOPED_PUBLICATION_HOLD:'true',
  CATALOGUE_SOURCE_MUTATION_GUARD:'1', CATALOGUE_PUBLISHER_ENABLED:'false',EXPECTED_WRITER:approved,
};
test('a newer controller must verify the old workflow and run the exact approved checkout',()=>{
  const calls=[];
  const pin=resolveWriter(env,(cmd,...args)=>{
    calls.push(cmd);
    if(cmd==='rev-parse')return args[0]==='HEAD'?head:approved;
    if(cmd==='diff')assert.ok(args.includes('.github/workflows/scheduled-maintenance.yml'));
  });
  assert.deepEqual(calls,['rev-parse','fetch','rev-parse','diff']);
  assert.equal(pin,approved);
  assert.equal(vercelRotation(env),false);
  const receipt=checkWriter(env,cmd=>cmd==='status'?'':approved);
  const checked={...env,VERIFIED_ENRICHMENT_CHECKOUT:receipt};
  assert.equal(vercelRotation(checked),true);
  for(const diff of [{GITHUB_WORKFLOW_REF:''},{GITHUB_ACTIONS:'false'},{CATALOGUE_SOURCE_MUTATION_GUARD:''},
    {VERDICT_VERCEL_HOME_CHUNK:'different.js'},{CATALOGUE_SCOPED_PUBLICATION_HOLD:'false'},
    {CATALOGUE_PUBLISHER_ENABLED:'true'},{CATALOGUE_PAIR_POLICY_ENABLED:'true'},{GITHUB_REF:'refs/heads/dev'}]){
    assert.equal(vercelRotation({...checked,...diff}),false);
    assert.throws(()=>checkWriter({...env,...diff},cmd=>cmd==='status'?'':approved));
  }
});
test('controller changes, missing commits, dirty files, revision and pin drift stop enrichment',()=>{
  assert.throws(()=>resolveWriter(env,()=>head));
  assert.throws(()=>resolveWriter(env,(cmd,arg)=>{
    if(cmd==='diff')throw Error('workflow changed');
    return arg==='HEAD'?head:approved;
  }),/workflow changed/);
  assert.throws(()=>checkWriter(env,()=>head));
  assert.throws(()=>checkWriter(env,cmd=>cmd==='status'?' M package.json':approved));
  assert.throws(()=>checkWriter({...env,EXPECTED_WRITER:head},()=>head));
  assert.throws(()=>resolveWriter({...env,CATALOGUE_VERCEL_ROTATION:'main:abcdefgh.js'},()=>head));
  assert.equal(resolveWriter({...env,GITHUB_SHA:approved},()=>approved),approved);
});
test('only storefront slots select a separate verified checkout',async()=>{
  const {storefrontWriterSlot}=await import('./resolve.mjs');
  const {writerReceipt}=await import('./writer-revision.mjs');
  const job='refresh-upcoming-snapshot';
  for (const hour of ['02','08','14','20']) {
    const slot='2026-12-29T'+hour+':53:00.000Z';
    assert.equal(storefrontWriterSlot(job,slot),hour==='08'||hour==='20');
    assert.equal(storefrontWriterSlot('players',slot),false);
  }
  assert.equal(storefrontWriterSlot(job,undefined),false);
  assert.equal(writerReceipt(job),'VERIFIED_STOREFRONT_CHECKOUT');
  assert.equal(writerReceipt('re-enrich'),'VERIFIED_ENRICHMENT_CHECKOUT');
  assert.throws(()=>writerReceipt('other'));
});
