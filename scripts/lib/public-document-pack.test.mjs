import test from 'node:test';
import assert from 'node:assert/strict';
import { GAME_DETAIL_COLUMNS, matchesPurchaserOwner } from '../../src/lib/services/document-contract.ts';
import { visibilityExclusions } from '../../src/lib/catalogue-admission.ts';
import { packPublicGameDocuments } from './public-document-pack.mjs';

const sample = {
  ...Object.fromEntries(GAME_DETAIL_COLUMNS.map(key => [key,null])),
  id:'base',slug:'base',title:'Sample',is_adult:false,
};
const live = { ...sample, id:'7ccd3c11-2d98-482d-a313-09827119f2fc',
  slug:'age-of-empires-iii-definitive-edition', steam_app_id:933110 };
const pack = (records, inventory = records) => packPublicGameDocuments({
  records, inventory, revision: visibilityExclusions,
});

test('keeps every reviewed identity component off the build path without expanding live access',()=>{
  assert.equal(matchesPurchaserOwner(live.steam_app_id,live.id,live.slug),true);
  for(const row of [live,{...live,id:'new',slug:'new'},{...live,slug:'new',steam_app_id:1},
    {...live,id:'new',steam_app_id:null}]) {
    const packed = pack([sample,row]);
    assert.deepEqual(packed.liveSlugs,[row.slug]);
    assert.deepEqual(JSON.parse(packed.data.toString()),sample);
    assert.equal(matchesPurchaserOwner(row.steam_app_id,row.id,row.slug),row===live);
  }
  assert.throws(()=>pack([sample,live],[sample,{...live,id:'new'}]),/inventory/);
});

test('rejects projection drift, unsafe records, old exclusions and aliases before rendering',()=>{
  for(const change of [{is_adult:true},{slug:'black-myth-wu-kong'},{slug:'nested/part'},
    {slug:'a'.repeat(101)},{title:' '},{private_note:'never pack'}]){
    assert.throws(()=>pack([{...sample,...change}]));
  }
  assert.throws(()=>packPublicGameDocuments({records:[sample],inventory:[sample],
    revision:'0'.repeat(64),columns:['slug','id']}),/exclusion/);
});

test('requires bounded anonymous RLS and a consistent read-only snapshot before data access',async()=>{
  const context={role:'anon',rls:true,ro:'on',isolation:'repeatable read',bounded:true};
  const { readPublicGameDocuments } = await import('./public-document-pack.mjs');
  const inventory=Array.from({length:250},(_,n)=>({id:String(n+1).padStart(3,'0'),slug:'game-'+n}));
  const options={revision:visibilityExclusions,inventory};
  const batch=inventory.map(item=>({item}));
  for(const change of [{role:'authenticated'},{rls:false},{ro:'off'},{isolation:'read committed'},{bounded:false}]){
    let count=0;
    await assert.rejects(readPublicGameDocuments({unsafe:async()=>{count++;return [{...context,...change}];}},options),/transaction/);
    assert.equal(count,1);
  }
  const run = (first,second) => {
    const results=[[context],first,second];
    return readPublicGameDocuments({unsafe:async()=>results.shift()},options);
  };
  assert.deepEqual(await run(batch,[]),inventory);
  await assert.rejects(run(batch.slice(1),[]),/Incomplete/);
  await assert.rejects(run(batch,[batch.at(-1)]),/changed/);
  await assert.rejects(run(batch,[{item:{id:'251',slug:'game-250'}}]),/changed/);
  await assert.rejects(run(batch.toReversed(),[]),/changed/);
});
