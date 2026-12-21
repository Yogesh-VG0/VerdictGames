import assert from 'node:assert/strict';
import test from 'node:test';
import {verifyRetainedDelivery} from './retained-delivery.mjs';

const build='a0e048a6d317fdb5612d1c5a0debdd73a7d2d82db1a54a8f38089dac67f00acb';
const pin='8a44da441ac0d2c4f6839865f6e55eec84804ca79e239613e5b02416f2932a23';
test('unreviewed builds and changed delivery cannot initiate certificate asset checks',async()=>{
  let calls=0;
  for(const args of [[null,pin],[build,build],[pin,pin],[build,undefined]])
    await assert.rejects(verifyRetainedDelivery(...args,async()=>{calls++}));
  assert.equal(calls,0);
});
test('the same four fixed requests reject substituted bytes despite matching delivery headers',async()=>{
  const paths=[];
  await assert.rejects(verifyRetainedDelivery(build,pin,async(url,options)=>{
    assert.equal(url.origin,'https://www.verdict.games');
    assert.equal(options.redirect,'error');
    assert.equal(options.credentials,'omit');
    paths.push(url.pathname);
    const css=url.pathname.endsWith('.css'),font=url.pathname.endsWith('.woff2');
    return new Response(new Uint8Array(css?8399:font?5892:76),{headers:{
      'Content-Type':css?'text/css':font?'font/woff2':'application/javascript',
      'Cache-Control':'private, max-age=3600, must-revalidate','X-Verdict-Asset':'direct-v1',
      'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'}});
  }));
  assert.equal(new Set(paths).size,4);
  assert.equal(paths.filter(path=>path.startsWith('/catalogue-runtime/')).length,1);
});
