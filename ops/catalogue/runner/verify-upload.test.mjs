import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { verifyUploadedModules } from './verify-upload.mjs';

test('only identical, timely, disabled modules produce a private receipt', () => {
  const generation = 'a'.repeat(64), current = 'b'.repeat(64);
  const source = generation + current;
  const digest = value => createHash('sha256').update(value).digest('hex');
  const receipt = { generation, active: false, client: { current, previous: null }, capturedAt: 1, expires: 21600001 };
  const proof = { ...receipt, catalogue: digest(source), wrapper: digest('browser'), files: 3 };
  const mod = (name, data) => ({ name, content_base64: Buffer.from(data).toString('base64') });
  const modules = [mod('index.mjs', 'browser'), mod('catalogue.mjs', source)];
  const v = { id: 'exact', main_module: 'index.mjs', assets: {}, modules, env: { secret: 'private-value' } };
  const verify = (changes = {}, now = 2) => verifyUploadedModules({ ...v, ...changes }, 'exact', proof, receipt, now);
  assert.equal(verify().active, false);
  assert.ok(!JSON.stringify(verify()).includes('private-value'));
  for (const changes of [{ id: 'other' }, { assets: null }, { main_module: 'catalogue.mjs' },
    { modules: modules.slice(1) }, { modules: [modules[1], modules[1]] },
    { modules: [mod('index.mjs', 'changed'), modules[1]] }]) assert.throws(() => verify(changes));
  assert.throws(() => verify({}, 10800001));
  assert.throws(() => verify({}, 0));
  receipt.client.current = 'd'.repeat(64);
  assert.throws(() => verify());
});
