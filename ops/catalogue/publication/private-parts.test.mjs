import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {coverageWindows} from './build-page-lanes.mjs';
import {privateParts,readPart} from './private-parts.mjs';

test('full windows require useful extension and respect both provider times and calendar rollover',()=>{
  const now=Date.parse('2026-12-20T12:00:00Z'),hour=3600000;
  const args={now,pages:now+4*hour,expiresAt:now+24*hour,
    upcoming:new Date(now-hour).toISOString(),calendar:new Date(now).toISOString()};
  const windows=coverageWindows(args);
  assert.ok(windows.at(-1).expires<now+11*hour&&windows.at(-1).expires>now+10*hour);
  for(const [i,w] of windows.entries()){
    assert.equal(w.issued,windows[0].issued+i*180000);
    assert.equal(w.expires,w.issued+300000);
  }
  assert.throws(()=>coverageWindows({...args,pages:now+11*hour-120000}));
  assert.throws(()=>coverageWindows({...args,calendar:new Date(now+1).toISOString()}));
  const end=Date.parse('2026-12-31T23:00:00Z'),time=new Date(end).toISOString();
  assert.throws(()=>coverageWindows({...args,now:end,pages:end+3*hour,expiresAt:end+24*hour,calendar:time,upcoming:time}));
});

test('sealed files deduplicate between lanes and bind content, generation, role and position',t=>{
  const dir=mkdtempSync(join(tmpdir(),'pair-parts-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const key=randomBytes(32).toString('base64'),generation='a'.repeat(64);
  const store=privateParts(dir,key,generation);
  const bytes=Buffer.from('verified page');
  const id=createHash('sha256').update(bytes).digest('hex');
  const pack={files:new Map([[id,bytes]])};
  assert.deepEqual(store.assets([pack,pack]),[0]);
  const [item]=store.receipts();
  assert.deepEqual(readPart(dir,key,generation,item),[[id,bytes.toString('base64')]]);
  assert.throws(()=>readPart(dir,key,'b'.repeat(64),item));
  for(const patch of [{role:'0-owner'},{index:3},{hash:'../unexpected'}])
    assert.throws(()=>readPart(dir,key,generation,{...item,...patch}));
  writeFileSync(join(dir,'paired-part-'+item.hash+'.bin'),bytes);
  assert.throws(()=>readPart(dir,key,generation,item));
});

test('UTC year rollover requires a populated matching next month from the same feed',()=>{
  const now=Date.parse('2026-12-31T21:00:00Z'),h=3600000;
  const calendar=new Date(now).toISOString();
  const args={now,pages:now+2*h,expiresAt:now+24*h,upcoming:calendar,calendar};
  const next=[{releaseDate:'2027-01-04'}];
  for(const invalid of [[],[null],[...next,{releaseDate:'2026-12-31'}]]){
    assert.throws(()=>coverageWindows({...args,next:invalid}));
  }
  const series=coverageWindows({...args,next});
  const midnight=now+3*h;
  const i=series.findIndex(w=>w.issued===midnight);
  assert.ok(i>0&&series[i-1].expires>midnight&&series.at(-1).expires<now+12*h);
  assert.throws(()=>coverageWindows({...args,next,expiresAt:midnight+150000}));
});
