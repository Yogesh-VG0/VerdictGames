import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { developerCardColumns, packStudios, parseStudios } from '../../src/lib/services/studio-contract.mjs';

const revision = 'a'.repeat(64);
const sample = {...Object.fromEntries(developerCardColumns.split(',').map(k => [k,null])),
  id:'1',slug:'one',developer:'Studio',title:'One',is_adult:false};
const options = { revision, inventory:[{id:'1',slug:'one'}], studios:['studio'] };
const pack = (...records) => packStudios({...options,records});

test('studio pack omits unrequested columns and binds the independent inventory',()=>{
  const {data,fingerprint} = pack({...sample,private_note:'must not serialize'});
  assert.deepEqual(parseStudios(data,fingerprint,revision).rows,[sample]);
  assert.throws(()=>parseStudios(data,fingerprint,'b'.repeat(64)),/manifest/);
  assert.throws(()=>parseStudios(Buffer.concat([data,Buffer.from(' ')]),fingerprint,revision),/digest/);
  for (const rows of [[],[sample,sample],[{...sample,id:'2'}],[{...sample,slug:'new'}]]) {
    assert.throws(()=>pack(...rows),/inventory|identity/);
  }
});

test('studio parser rejects re-signed shape drift, hidden games and unsafe routes',()=>{
  const {data}=pack(sample);
  for(const change of [{is_adult:true},{is_adult:null},{secret:'test'},{title:''},{genres:undefined}]) {
    const bytes=Buffer.from(JSON.stringify({...JSON.parse(data),rows:[{...sample,...change}]}));
    assert.throws(()=>parseStudios(bytes,createHash('sha256').update(bytes).digest('hex'),revision),/projection/);
  }
  for(const studios of [[],['a','a'],['../game/title']]) {
    assert.throws(()=>packStudios({...options,studios,records:[sample]}),/manifest/);
  }
});
