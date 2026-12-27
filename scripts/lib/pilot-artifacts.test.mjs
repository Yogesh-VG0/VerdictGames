import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { packDocuments } from './document-pack.mjs';
import { visibilityExclusions } from '../../src/lib/catalogue-admission.ts';
import { createHash } from 'node:crypto';
import { checkedPilotWindow, offlineStaticRouting, checkedPilotAssets, incrementalPilot, inspectPilot } from './pilot-artifacts.mjs';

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
  const window = { origin: 'https://verdictgames-catalogue-pilot.example.workers.dev',
    startsAt: packed.capturedAt, endsAt: packed.capturedAt + 900000 };
  const checked = checkedPilotWindow(root, scope, before.digest, '1'.repeat(64), window);
  assert.deepEqual(checked.input.index, packed.index);
  assert.deepEqual(checked.assets, packed.assets);
  assert.deepEqual(checked.receipt.paths, Object.keys(packed.index));
  assert.deepEqual(Object.keys(checked.input.files), ['/_next/static/test.js']);
  assert.throws(() => checkedPilotWindow(root, scope, '2'.repeat(64), '1'.repeat(64), window));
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
  put('BUILD_ID',scope.head);
  const copy = mkdtempSync(join(tmpdir(), 'prior-'));
  t.after(() => rmSync(copy,{recursive:true,force:true}));
  cpSync(root,copy,{recursive:true});
  const prior = {root:copy,scope,digest:inspect().digest};
  const later = {...scope,stamp:{...scope.stamp,started:2000000}};
  const candidate = () => ({root,scope:later,digest:inspectPilot(root,later).digest});
  assert.equal(incrementalPilot(prior,candidate(),2000).changedBytes,0);
  assert.throws(() => incrementalPilot(prior,prior,2000));
  assert.throws(() => incrementalPilot(prior,candidate(),1999));
  assert.throws(() => incrementalPilot(prior,candidate(),21602000));
  const unchanged = candidate();
  const file = 'server/app/game/game-0.rsc';
  put(file,inventory[0].id+'changed');
  assert.throws(() => incrementalPilot(prior,unchanged,2000));
  const delta = incrementalPilot(prior,candidate(),2000);
  assert.equal(delta.changed.length,1);
  assert.equal(delta.changedBytes,body.length+7);
  assert.deepEqual(delta.retired,['/'+first.sha+'.bin']);
  assert.ok(!delta.assets.has(delta.retired[0]));
  assert.equal(delta.assets.size,13);
  put(file,inventory[0].id);
  assert.equal(incrementalPilot(prior,candidate(),2000).changed.length,0);
  put('BUILD_ID','other');
  assert.throws(() => incrementalPilot(prior,candidate(),2000));
  put('BUILD_ID',scope.head);
  put('static/test.js','drift');
  assert.throws(() => incrementalPilot(prior,candidate(),2000));
  put('static/test.js','public');
  put('server/route-cache/APP_PAGE/old.html','stale');
  assert.throws(inspect);
  rmSync(join(root,'server/route-cache'),{recursive:true});
  put('server/app/game/unexpected.html','extra');
  assert.throws(inspect);
});

test('public routing comparison defaults to protection and requires exact reviewed bytes', () => {
  const name = '/_next/static/chunks/abc-123.js';
  const bytes = Buffer.from('test');
  const sha = createHash('sha256').update(bytes).digest('hex');
  const assets = new Map([[name,bytes],['/catalogue.bin',bytes]]);
  const review = new Map([[name,sha]]);
  assert.equal(offlineStaticRouting(assets),true);
  assert.equal(offlineStaticRouting(new Map(),review),true);
  assert.deepEqual(offlineStaticRouting(assets,review),['/*','!'+name]);
  assert.throws(() => offlineStaticRouting(new Map([[name,Buffer.from('drift')]]),review));
  for (const path of ['/catalogue.bin',name+'?v',name+'*',name+'/../foo.js',
    name+'.map',name.replace('abc','%2f'),name.replace('chunks','build-id')]) {
    assert.throws(() => offlineStaticRouting(assets,new Map([[path,sha]])));
  }
});

test('local routing stays within 100 patterns with deterministic overflow', () => {
  const entries = Array.from({length:102},(_,i) =>
    ['/_next/static/chunks/'+i+'.css',Buffer.alloc(i+1)]);
  const review = new Map(entries.map(([path,data]) =>
    [path,createHash('sha256').update(data).digest('hex')]));
  const rules = offlineStaticRouting(new Map(entries),review);
  assert.equal(rules.length,100);
  assert.equal(rules[0],'/*');
  assert.deepEqual(rules.slice(1),entries.slice(3).reverse().map(([path]) => '!'+path));
});
