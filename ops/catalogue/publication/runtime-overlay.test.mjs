import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {prepareRuntimeOverlay} from './runtime-overlay.mjs';
import {applicationRuntime} from '../edge/application-runtime.mjs';

test('additional application assets preserve all signed paths and reject incomplete output',async()=>{
  const sha=b=>createHash('sha256').update(b).digest('hex');
  const old='/_next/static/chunks/12345678.js',file=Buffer.from('old');
  const path='/_next/static/a793d7d7-2506-431a-a533-d552872557dd/_buildManifest.js';
  const input={build:sha('app'),generation:sha('generation'),staticPin:sha('static'),
    inventory:[[old,file.length,sha(file)]],expires:Date.now()+60000};
  const files=new Map([[path,Buffer.from('new')],[old,file]]);
  const overlay=await prepareRuntimeOverlay(input,files);
  assert.equal(overlay.manifest.entries.length,1);
  assert.equal(sha(overlay.assets.get(overlay.pin)),overlay.pin);
  const read=applicationRuntime(overlay.manifest);
  assert.equal(read(old,'GET',{}),null);
  const response=await read(path,'GET',{APP_RUNTIME_PIN:overlay.receipt.overlay,
    PUBLIC_CATALOGUE_GENERATION:input.generation,
    APP_RUNTIME_BYTES:{fetch:req=>new Response(overlay.assets.get(new URL(req.url).pathname.slice(1)))}});
  assert.equal(await response.text(),'new');
  files.set(old,Buffer.from('bad'));
  await assert.rejects(prepareRuntimeOverlay(input,files),/changed/);
  files.set(old,file);
  files.set('/_next/static/unknown.js',file);
  await assert.rejects(prepareRuntimeOverlay(input,files),/Unserved/);
});
