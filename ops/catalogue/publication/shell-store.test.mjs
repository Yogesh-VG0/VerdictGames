import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {shellStore} from './shell-store.mjs';

test('shared immutable bytes survive restart, retain the longer lease and expire in bounded batches',t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  let time=123456;
  const storage={sql:{exec(q,...args){
    const rows=db.prepare(q).all(...args.map(x=>x instanceof ArrayBuffer?new Uint8Array(x):x));
    return {toArray:()=>rows};
  }}};
  const open=()=>shellStore(storage,()=>time);
  const store=open();
  const page=Buffer.from('otherHTMLother').subarray(5,9);
  const hash=b=>createHash('sha256').update(b).digest('hex');
  const pin=hash(page);
  for(const exp of [time,time+86400001,NaN])assert.throws(()=>store.putIfAbsent(pin,page,exp));
  assert.throws(()=>store.putIfAbsent(pin,Buffer.from('bad'),time+100));
  store.putIfAbsent(pin,page,time+86400000);
  store.putIfAbsent(pin,page,time+300000);
  for(let n=0;n<65;n++){
    const bytes=Buffer.from(String(n));
    store.putIfAbsent(hash(bytes),bytes,time+300000);
  }
  time+=900001;
  const next=open();
  const count=()=>db.prepare('SELECT count(*) AS n FROM shell_bytes').get().n;
  next.prune();
  assert.equal(count(),2);
  next.prune();
  assert.equal(count(),1);
  assert.deepEqual(Buffer.from(next.get(pin)),page);
  db.prepare('UPDATE shell_bytes SET body=?').run(Buffer.from('bad'));
  next.putIfAbsent(pin,page,time+86400000);
  assert.notEqual(hash(next.get(pin)),pin);
  time+=86400000;
  assert.equal(next.get(pin),undefined);
  next.prune();
  assert.equal(count(),0);
});
