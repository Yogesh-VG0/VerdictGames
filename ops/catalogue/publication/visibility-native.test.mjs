import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import native from '../edge/visibility-native.mjs';
import original from '../edge/visibility-status.mjs';

const endpoint = 'https://verdictgames-withdrawal-ledger-rehearsal.yogeshvadivel456.workers.dev/internal/visibility';

test('native entry point preserves the ledger protocol and checks both fences on every read', async t => {
  // Only workerd exposes timingSafeEqual on SubtleCrypto. Keep the Node adapter test-local.
  if (!crypto.subtle.timingSafeEqual) {
    Object.defineProperty(crypto.subtle, 'timingSafeEqual', { configurable: true, value: timingSafeEqual });
    t.after(() => { delete crypto.subtle.timingSafeEqual; });
  }
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  for (const name of ['withdrawal-ledger', 'source-mutation-barrier']) {
    db.exec(readFileSync(new URL('../database/' + name + '.sql', import.meta.url), 'utf8'));
  }
  const token = 'b'.repeat(64);
  let reads = 0;
  const env = {
    VERDICT_VISIBILITY_ACCESS: token,
    VISIBILITY: {
      withSession(mode) {
        assert.equal(mode, 'first-primary');
        return { prepare(sql) { return { first() { reads++; return db.prepare(sql).get(); } }; } };
      },
    },
  };
  async function check(status, expectedReads, { url = endpoint, method = 'POST', body, headers = {} } = {}) {
    const challenge = randomUUID();
    const request = () => new Request(url, { method, body, headers: {
      authorization: 'Bearer ' + token, 'X-Visibility-Challenge': challenge, ...headers,
    } });
    const reference = await original.fetch(request(), env);
    const before = reads;
    const actual = await native.fetch(request(), env);
    assert.equal(reads - before, expectedReads);
    assert.equal(actual.status, status);
    assert.equal(actual.status, reference.status);
    assert.deepEqual([...actual.headers], [...reference.headers]);
    assert.equal(actual.headers.get('cache-control'), 'private, no-store');
    assert.equal(actual.headers.get('x-visibility-challenge'), status === 204 ? challenge : null);
    assert.equal(actual.body, null);
  }
  for (const invalid of [
    { method: 'GET' }, { url: endpoint + '?extra=1' }, { url: endpoint.replace('workers.dev', 'invalid') },
    { body: 'x' }, { headers: { authorization: 'Bearer ' + 'a'.repeat(64) } },
    { headers: { 'X-Visibility-Challenge': 'invalid' } },
  ]) await check(404, 0, invalid);
  await check(204, 1);
  db.exec("INSERT INTO visibility_command VALUES ('c','g','a','slug','withdraw',1,NULL)");
  await check(404, 1);
  db.exec("UPDATE visibility_command SET source_revision=2 WHERE command_id='c'");
  await check(204, 1);
  db.exec("INSERT INTO source_mutation_barrier(command_id,intent_sha256) VALUES ('m',lower(hex(randomblob(32))))");
  await check(404, 1);
  db.exec("DELETE FROM source_mutation_barrier WHERE command_id='m'");
  await check(204, 1);
  db.exec('DROP TABLE visibility_epoch');
  await check(404, 1);
});
