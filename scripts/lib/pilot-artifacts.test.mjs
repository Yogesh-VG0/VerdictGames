import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { packDocuments } from './document-pack.mjs';
import { visibilityExclusions } from '../../src/lib/catalogue-admission.ts';
import { checkedPilotAssets, inspectPilot } from './pilot-artifacts.mjs';

test('pilot receipts bind source, visibility, HTML, Flight, segment bytes and traces', t => {
  const root = mkdtempSync(join(tmpdir(), 'pilot-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  function put(name,data) {
    const path = join(root,name);
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,typeof data === 'string' ? data : JSON.stringify(data));
  }
  const inventory = Array.from({length:12},(_,i) => ({
    id:'00000000-0000-0000-0000-' + String(i).padStart(12,'0'),slug:'game-' + i,
  }));
  const scope = {...packDocuments({inventory, records:inventory, columns:['id','slug'], revision:visibilityExclusions}),inventory,revision:visibilityExclusions,head:'a'.repeat(40),
    stamp:{started:123,digest:'b'.repeat(64)}};
  const routes = {};
  put('BUILD_ID','test');
  put('static/test.js','public');
  for (const name of ['server/test','next-minimal-server.js','next-server.js']) {
    put(name+'.nft.json',{files:[]});
  }
  for (const {slug,id} of inventory) {
    const path = '/game/'+slug;
    const base = 'server/app'+path;
    const html = id + '<link rel="canonical" href="https://www.verdict.games'+path+'"/>';
    routes[path] = {response:'complete',compute:'static',initialRevalidateSeconds:21600,
      srcRoute:'/game/[slug]',dataRoute:path+'.rsc',htmlSize:html.length};
    put(base+'.html',html);
    put(base+'.rsc',id);
    const segmentPaths = ['/_tree','/_head','/_index','/game','/game/$d$slug','/game/$d$slug/__PAGE__'];
    put(base+'.meta',{headers:{'x-nextjs-prerender':'1'},segmentPaths});
    for (const name of segmentPaths) put(base+'.segments'+name+'.segment.rsc','segment');
  }
  put('prerender-manifest.json',{routes});
  const inspect = () => inspectPilot(root,scope);
  const before = inspect();
  assert.throws(() => inspectPilot(root,{...scope,data:Buffer.concat([scope.data,Buffer.of(0)])}));
  assert.throws(() => inspectPilot(root,{...scope,inventory:inventory.slice().reverse()}));
  assert.equal(before.blocks8KiB,96);
  const packed = checkedPilotAssets(root,scope,before.digest);
  assert.equal(packed.assets.size,13);
  assert.equal(packed.assets.get('/_next/static/test.js').toString(),'public');
  const first = packed.index['/game/game-0'];
  const body = packed.assets.get('/'+first.sha+'.bin');
  assert.equal(first.offsets.length,9);
  assert.equal(first.offsets[8],body.length);
  assert.equal(body.subarray(first.offsets[1],first.offsets[2]).toString(),inventory[0].id);
  put('static/test.js','other build');
  assert.throws(() => checkedPilotAssets(root,scope,before.digest));
  put('static/test.js','public');
  for (const name of ['static/game.bin','static/private.nft.json','static/test.js.map']) {
    put(name,'unexpected');
    assert.throws(inspect);
    rmSync(join(root,name));
  }
  assert.deepEqual(inspect(),before);
  assert.throws(() => inspectPilot(root,{...scope,inventory:inventory.slice(1)}));
  assert.throws(() => inspectPilot(root,{...scope,revision:'x'}));
  for (const name of ['server/app/game/game-1.rsc','server/app/game/game-1.segments/_tree.segment.rsc']) {
    put(name,inventory[1].id+'updated');
    assert.notEqual(inspect().digest,before.digest);
    put(name,name.includes('segments') ? 'segment' : inventory[1].id);
  }
  for (const [name,value,restore] of [
    ['server/test.nft.json',{files:['../../.verdict-build/games.bin']},{files:[]}],
    ['static/test.js',scope.data.toString(),'public'],
    ['server/app/game/game-1.rsc',inventory[0].id,inventory[1].id],
    ['prerender-manifest.json',{routes:{...routes,'/game/extra':{}}},{routes}],
  ]) {
    put(name,value);
    assert.throws(inspect);
    put(name,restore);
  }
  assert.deepEqual(inspect(),before);
  put('server/route-cache/APP_PAGE/old.html','stale');
  assert.throws(inspect);
  rmSync(join(root,'server/route-cache'),{recursive:true});
  put('server/app/game/unexpected.html','extra');
  assert.throws(inspect);
});
