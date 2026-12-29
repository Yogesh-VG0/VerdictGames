import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { currentBrowserGraph } from './browser-gate.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const file = 'chunks/app.js';
const font = 'media/font.woff2';
const old = 'chunks/old.js';
const files = new Map([[file,'current'], [font,'font'], [old,'previous']]);
const manifest = Buffer.from(JSON.stringify([file,font].map(name => [name, hash(files.get(name))])));
const deployment = 'vgcat-' + '1'.repeat(32);
const receipt = { deployment, client:{current:hash(manifest), files:files.size} };

test('new pages must not hydrate using a previous chunk or an invalid deployment query', () => {
  const current = currentBrowserGraph(receipt, manifest, name => files.get(name));
  assert.ok(current(file, '?dpl=' + deployment));
  assert.ok(current(font, ''));
  assert.equal(current(old, ''), false);
  assert.equal(current(old, '?dpl=' + deployment), false);
  for (const search of ['?dpl=vgcat-' + '2'.repeat(32), '?dpl=' + deployment + '&v=1', '?other=1'])
    assert.equal(current(file, search), false);
});

test('a different current manifest or different staged bytes fail before the browser starts', () => {
  assert.throws(() => currentBrowserGraph(receipt, Buffer.from('[]'), name => files.get(name)));
  assert.throws(() => currentBrowserGraph(receipt, manifest, () => 'different'));
});
