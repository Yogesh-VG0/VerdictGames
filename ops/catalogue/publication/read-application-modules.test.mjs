import test from 'node:test';
import assert from 'node:assert/strict';
import {readApplicationModules} from './read-application-modules.mjs';
import {migrationDigest as digest} from './reconcile-current-data.mjs';

const worker={name:'verdictgames-r123456789abc-account',version:'one',etag:'expected'};
const build=digest([{type:'ESModule',path:'index.mjs',contents:'export default {}'}]);
function source({path='app/index.mjs',body='export default {}',drift=false}={}){
  let reads=0;
  return readApplicationModules({accountId:'a'.repeat(32),worker,build,token:'test',
    client:{readDeployment:async()=>++reads===2&&drift?'two':'one',
      readVersion:async()=>({resources:{script:{etag:'expected'}}})},
    request:async(url,options)=>{
      assert.equal(options.redirect,'error');
      assert.ok(url.endsWith('/workers/scripts/'+worker.name));
      const form=new FormData();
      form.set(path,body);
      form.set('entry.mjs','excluded');
      form.set('private-fallback.mjs','excluded');
      return new Response(form);
    }});
}
test('reconstructs the application without either private wrapper',async()=>{
  assert.equal(digest(await source()),build);
});
test('changed bytes, unsafe paths and a mid-read deployment change fail closed',async()=>{
  await assert.rejects(source({path:'app/../index.mjs'}));
  await assert.rejects(source({body:'changed'}));
  await assert.rejects(source({drift:true}));
});
