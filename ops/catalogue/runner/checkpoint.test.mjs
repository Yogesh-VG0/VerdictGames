import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomBytes } from 'node:crypto';
import { candidates, chooseSeed } from './checkpoint.mjs';
import { recoverySeed, restoreSource, sealSource } from '../../../scripts/lib/catalogue-hosted-source.mjs';

const sha = data => createHash('sha256').update(data).digest('hex');
const now = Date.now();
const day = 86400000;
const secret = randomBytes(32).toString('hex');
const run = id => ({ id, head_sha: 'a'.repeat(40), status: 'completed', conclusion: 'success',
  head_branch: 'main', repository_id: 1171551215, head_repository_id: 1171551215 });
function fixture(id, age, duration = 2) {
  const baseline = { started: (now - age) * 1000, rows: [{ item: { id } }] };
  const bytes = sealSource({ baseline, pinnedDigest: sha(JSON.stringify(baseline)), client: 'old', release: 'never' }, secret);
  return { id, expired: false, name: 'sealed-source-v1', workflow_run: run(id),
    created_at: new Date(now - age).toISOString(), expires_at: new Date(now - age + duration * day).toISOString(),
    size_in_bytes: bytes.length, digest: 'sha256:' + sha(bytes), bytes };
}
const extract = a => a;
const download = a => a.bytes;
test('only the latest eligible main artifact can win, independent of list order', () => {
  const a = fixture(1, 60000, 7), b = fixture(2, 5000);
  const list = candidates([run(1),run(2)], [a,b], now);
  assert.deepEqual(list, [b,a]);
  const chosen = chooseSeed(list,secret,download,extract,now);
  assert.equal(chosen.run, 2);
  assert.equal(chosen.retention, 2);
  for (const change of [{ expired:true }, { name:'other' }, { workflow_run: { ...run(2),head_branch:'else' } },
    { workflow_run: { ...run(2),head_repository_id:1 } }, { workflow_run:{ ...run(2),head_sha:'f'.repeat(40) } }])
    assert.equal(candidates([run(2)], [{ ...b,...change }], now).length,0);
  assert.equal(candidates([{ ...run(2),conclusion:'failure' }],[b],now).length,0);
  assert.equal(candidates([run(2)],[b,b],now).length,0);
});

test('reject broken transfer, bad authentication and expired seed without full export', () => {
  const items = [fixture(3,1000),fixture(2,2000),fixture(1,3*day,7)];
  const result = chooseSeed(items, secret, a => a.id === 3 ? Buffer.alloc(0) : a.bytes,
    zip => zip === items[1].bytes ? Buffer.alloc(zip.length) : zip, now);
  assert.equal(result.run,1);
  assert.equal(result.recovery,true);
  assert.equal(result.retention,7);
  assert.throws(() => restoreSource(result.bytes,secret,now));
  const seed = recoverySeed(result.bytes,secret,now);
  assert.equal(seed.client,undefined);
  assert.equal(seed.release,undefined);
  assert.equal(seed.baseline.rows[0].item.id,1);
  assert.throws(() => chooseSeed(items,secret,download,extract,now+8*day));
  assert.throws(() => chooseSeed(items,'b'.repeat(64),download,extract,now));
  assert.throws(() => chooseSeed([],secret,download,extract,now));
});

test('limit downloads to three and rotate the longer retention daily', () => {
  const items = [fixture(4,1000),fixture(3,2000),fixture(2,3000),fixture(1,day+10,7)];
  const ids = [];
  assert.throws(() => chooseSeed(items,secret,a => {ids.push(a.id);throw Error();},extract,now));
  assert.deepEqual(ids,[4,3,1]);
  assert.equal(chooseSeed(items,secret,download,extract,now).retention,7);
});
