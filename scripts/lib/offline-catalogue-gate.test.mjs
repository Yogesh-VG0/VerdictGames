import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  catalogueRevision,
  epoch,
  visibilityExclusions,
} from '../../src/lib/catalogue-revision.mjs';
import { offlinePublicationGate } from './offline-catalogue-gate.mjs';

function fixture(window = {}) {
  const generation = randomBytes(32).toString('hex');
  const capturedAt = Date.now() - 500;
  const path = '/game/fixture';
  const gate = offlinePublicationGate({
    generation,
    capturedAt,
    paths: [path],
    ...window,
  });
  const token = randomBytes(32).toString('hex');
  const log = [];
  const env = {
    VERDICT_VISIBILITY_ACCESS: token,
    VERDICT_VISIBILITY_ENDPOINT:
      'https://verdictgames-withdrawal-ledger-rehearsal.yogeshvadivel456.workers.dev/internal/visibility',
    LEDGER: {
      async fetch(url, init) {
        const req = new Request(url, init);
        log.push(req);
        return new Response(null, {
          status: 204,
          headers: {
            'cache-control': 'private, no-store',
            'x-visibility-epoch': String(epoch),
            'x-visibility-exclusions': visibilityExclusions,
            'x-visibility-challenge': req.headers.get('x-visibility-challenge'),
          },
        });
      },
    },
  };
  const nonce = randomUUID();
  const check = (changes = {}, body) =>
    gate.fetch(
      new Request('https://gate.invalid/check', {
        method: 'POST',
        body,
        headers: {
          'x-generation': generation,
          'x-path': path,
          'x-verdict-revision': catalogueRevision,
          'x-challenge': nonce,
          ...changes,
        },
      }),
      env,
    );
  return { log, check, env, nonce, capturedAt };
}
test('timeout closes the gate even if the primary read never settles',async t=>{
  const {env,check}=fixture();
  const controller=new AbortController();
  t.mock.method(AbortSignal,'timeout',()=>controller.signal);
  env.LEDGER.fetch=()=>{
    queueMicrotask(()=>controller.abort());
    return new Promise(()=>{});
  };
  let timer;
  try {
    const result=await Promise.race([check(),new Promise(resolve=>{
      timer=setTimeout(()=>resolve({status:'still waiting'}),250);
    })]);
    assert.equal(result.status,503);
  } finally { clearTimeout(timer); }
});

test('a ledger callback that ignores cancellation cannot approve after timeout',async t=>{
  const {env,check}=fixture();
  const controller=new AbortController();
  t.mock.method(AbortSignal,'timeout',()=>controller.signal);
  const send=env.LEDGER.fetch;
  env.LEDGER.fetch=async (...args)=>{
    const response=await send(...args);
    controller.abort();
    return response;
  };
  assert.equal((await check()).status,503);
});

test('each approval uses a different primary challenge and a fixed publication deadline', async () => {
  const { log, check, env, nonce, capturedAt } = fixture();
  for (let i = 0; i < 2; i++) {
    const result = await check();
    assert.equal(result.status, 204);
    assert.equal(result.headers.get('x-challenge'), nonce);
    assert.equal(
      result.headers.get('x-fresh-until'),
      String(capturedAt + 21600000),
    );
    assert.equal(result.headers.get('authorization'), null);
    const req = log[i];
    assert.equal(req.method, 'POST');
    assert.equal(req.url, env.VERDICT_VISIBILITY_ENDPOINT);
    assert.equal(req.redirect, 'manual');
    assert.equal(req.headers.has('cookie'), false);
    assert.equal(req.headers.has('x-path'), false);
    assert.notEqual(req.headers.get('x-visibility-challenge'), nonce);
  }
  assert.notEqual(
    log[0].headers.get('x-visibility-challenge'),
    log[1].headers.get('x-visibility-challenge'),
  );
});
test('an obsolete publication and unmatched or credentialed requests cannot consume ledger reads', async () => {
  const { log, check, env } = fixture();
  for (const change of [
    { 'x-generation': '0'.repeat(64) },
    { 'x-path': '/game/another' },
    { 'x-verdict-revision': 'old' },
    { cookie: 'session=fixture' },
    { authorization: 'fixture' },
    { 'x-challenge': 'invalid' },
  ]) {
    assert.equal((await check(change)).status, 503);
  }
  assert.equal((await check({}, 'body')).status, 503);
  delete env.VERDICT_VISIBILITY_ACCESS;
  assert.equal((await check()).status, 503);
  assert.equal(log.length, 0);
});
test('refuse expired authority, unsettled commands, revision drift and unavailable primary', async () => {
  for (const header of [
    'x-visibility-exclusions',
    'x-visibility-epoch',
    'x-visibility-challenge',
    'cache-control',
    'set-cookie',
  ]) {
    const { env, check } = fixture();
    const call = env.LEDGER.fetch;
    env.LEDGER.fetch = async (...args) => {
      const res = await call(...args);
      res.headers.set(header, 'stale');
      return res;
    };
    assert.equal((await check()).status, 503);
  }
  const { env, check } = fixture();
  env.LEDGER.fetch = async () => new Response(null, { status: 404 });
  assert.equal((await check()).status, 503);
  env.LEDGER.fetch = async () => {
    throw Error('offline');
  };
  assert.equal((await check()).status, 503);
  delete env.LEDGER;
  assert.equal((await check()).status, 503);
});

test('the ledger independently enforces both ends of the short approval', async t => {
  const startsAt = Date.now() + 1000;
  const endsAt = startsAt + 900000;
  for (const window of [{startsAt}, {endsAt}, {startsAt, endsAt: endsAt + 1}, {startsAt, endsAt: startsAt}])
    assert.throws(() => fixture(window));
  const { check, log } = fixture({startsAt, endsAt});
  const clock = t.mock.method(Date, 'now', () => startsAt - 1);
  assert.equal((await check()).status, 503);
  clock.mock.mockImplementation(() => startsAt);
  const accepted = await check();
  assert.equal(accepted.status, 204);
  assert.equal(accepted.headers.get('x-fresh-until'), String(endsAt));
  clock.mock.mockImplementation(() => endsAt);
  assert.equal((await check()).status, 503);
  assert.equal(log.length, 1);
});
