import test from 'node:test';
import assert from 'node:assert/strict';
import {selectPublicBuildKey,verifyPublicBytes} from './public-build-credentials.mjs';

const row={type:'publishable',api_key:'sb_publishable_'+'a'.repeat(25)};
const secret='sb_secret_'+'b'.repeat(32);
const jwt=role=>[JSON.stringify({alg:'HS256'}),JSON.stringify({role}),'test signature']
  .map(s=>Buffer.from(s).toString('base64url')).join('.');
test('public builds select a single publishable string, never a collection',()=>{
  assert.equal(selectPublicBuildKey([{type:'secret',api_key:secret},row]),row.api_key);
  for(const input of [[],null,[row,row],[{...row,api_key:[row.api_key]}],
      [{...row,api_key:row.api_key+' '+secret}],[{...row,api_key:jwt('service_role')}]]){
    assert.throws(()=>selectPublicBuildKey(input),/exactly one/);
  }
});
test('reject embedded private credentials without exposing their values',()=>{
  verifyPublicBytes(row.api_key);
  verifyPublicBytes(jwt('anon'));
  for(const key of [secret,jwt('service_role'),jwt('authenticated'),'custom-private-value']){
    const forbidden=key.startsWith('custom')?[key]:[];
    assert.throws(()=>verifyPublicBytes(Buffer.from('prefix '+key+' suffix'),forbidden),
      err=>err.message==='Private credential in build output');
  }
});
