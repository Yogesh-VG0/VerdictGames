import test from 'node:test';
import assert from 'node:assert/strict';
import {queueDigest,windowFor,readIntakeWindow,steamEvidenceAllowed} from './expansion-intake.mjs';

import {storefrontOperator,storefrontAdmissionConfig} from './storefront-admission-config.mjs';

const storefront='igdb-steam-v1:'+storefrontOperator;
const rows = Array.from({length:15},(_,i)=>[i+1,i+101,String(i%10).repeat(64)]);
test('the pinned queue advances through the end without dropping a candidate',()=>{
  assert.match(queueDigest(rows),/^[a-f0-9]{64}$/);
  assert.equal(windowFor(rows,14).length,12);
  assert.deepEqual(windowFor(rows,14).map(x=>x.index),[14,0,1,2,3,4,5,6,7,8,9,10]);
  assert.throws(()=>queueDigest([...rows,rows[0]]),/Invalid intake hint/);
  assert.throws(()=>windowFor(rows,15),/checkpoint/);
});
test('activation needs a fresh official slot and writer pin before a database read',async()=>{
  const sql={begin:()=>{throw Error('must never connect');}};
  const slot=new Date(Math.floor(Date.now()/60000)*60000).toISOString();
  assert.equal(await readIntakeWindow(sql,slot,{}),null);
  assert.equal(await readIntakeWindow(sql,slot,{VERDICT_STOREFRONT_ADMISSION:storefront}),null);
  for(const pin of ['wrong','1'.repeat(64)]){
    await assert.rejects(readIntakeWindow(sql,slot,{VERDICT_STOREFRONT_ADMISSION:storefront+':expansion:'+pin}),/Unqualified/);
  }
});
test('edition drift and classified adult content remain held',()=>{
  const game={name:'Fixture 2'};
  const storefront={name:'Fixture II',content_descriptors:{ids:[]}};
  assert.equal(steamEvidenceAllowed(game,storefront),true);
  assert.equal(steamEvidenceAllowed(game,{...storefront,name:'Fixture II Deluxe Edition'}),false);
  assert.equal(steamEvidenceAllowed(game,{...storefront,content_descriptors:{ids:[3]}}),false);
  assert.equal(steamEvidenceAllowed(game,{name:'Fixture 2'}),false);
});

test('only the existing operator and an explicitly pinned expansion generation may select a queue',()=>{
  const valid=storefront+':expansion:'+queueDigest(rows);
  assert.deepEqual(storefrontAdmissionConfig(storefront),{expansion:null});
  assert.deepEqual(storefrontAdmissionConfig(valid),{expansion:queueDigest(rows)});
  for(const value of [valid+'x',valid.slice(0,-1),valid+'\n', valid.replace(storefrontOperator,'0'.repeat(64))]){
    assert.equal(storefrontAdmissionConfig(value),null);
  }
});
