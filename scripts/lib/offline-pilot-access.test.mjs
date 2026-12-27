import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { epoch, visibilityExclusions, catalogueRevision } from '../../src/lib/catalogue-revision.mjs';
import { offlinePublicationGate } from './offline-catalogue-gate.mjs';
import { pilotWindowReceipt, offlinePilotAccess } from './offline-pilot-access.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const audience = '1'.repeat(64);
const allowed = { access: { aud: audience } };
const path = '/_next/static/immutable/chunks/a.js';
const cookie = 'CF_Authorization=local.fixture.only';
function setup(capturedAt = Date.now() - 500) {
  const scope = { index: {}, capturedAt, audience, files: { [path]: { length: 4, sha: sha('body') } } };
  const worker = offlinePilotAccess(scope);
  const env = {
    GENERATION: sha(JSON.stringify([catalogueRevision, capturedAt, {}])),
    ASSETS: { fetch() { throw Error('Unexpected asset lookup'); } },
  };
  const send = (ctx, headers = {}, url = path, method = 'GET') =>
    worker.fetch(new Request('https://pilot.invalid' + url, { headers, method }), env, ctx);
  return { env, send, scope };
}

test('requires platform admission for pages, chunks, and private packs', async () => {
  const { send, scope } = setup();
  assert.throws(() => offlinePilotAccess({ ...scope, audience: '' }));
  const headers = { cookie, 'cf-access-jwt-assertion': 'fixture', 'x-access-aud': audience };
  for (const ctx of [undefined, {}, { access: { aud: 'wrong' } }]) {
    for (const url of [path, '/game/example', '/pack.bin']) {
      const res = await send(ctx, headers, url);
      assert.equal(res.status, 403);
      assert.equal(res.headers.get('cache-control'), 'private, no-store');
      assert.equal(await res.text(), '');
    }
  }
});

test('only public build assets pass, credentials never reach storage', async () => {
  const { send, env } = setup();
  let calls = 0;
  env.ASSETS.fetch = (url, opts) => {
    calls++;
    assert.equal(url, 'https://pilot.invalid' + path);
    assert.equal(opts.headers, undefined);
    return new Response('body');
  };
  for (const headers of [{ cookie: cookie + '; session=test' }, { cookie: cookie + '; ' + cookie },
    { cookie: 'session=test' }, { authorization: 'Bearer x' }, { range: 'bytes=0-1' }, { 'next-action': '1' }])
    assert.equal((await send(allowed, headers)).status, 503);
  for (const url of ['/pack.bin', path + '.map', '/_next/static/other.js'])
    assert.equal((await send(allowed, {}, url)).status, 404);
  assert.equal(calls, 0);
  const res = await send(allowed, { cookie, 'cf-access-jwt-assertion': 'fixture' }, path + '?ignored');
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'body');
  assert.equal(res.headers.get('cdn-cache-control'), 'no-store');
  assert.equal(await (await send(allowed, {}, path, 'HEAD')).text(), '');
  env.GENERATION = 'other';
  assert.equal((await send(allowed)).status, 503);
  assert.equal(calls, 2);
});

test('rejects expiry, clock skew, corrupt assets and upstream cookies', async () => {
  const { env, send } = setup();
  for (const offset of [-21600001, 60000]) {
    const fixture = setup(Date.now() + offset);
    fixture.env.ASSETS.fetch = () => new Response('body');
    assert.equal((await fixture.send(allowed)).status, 503);
  }
  for (const response of [new Response('bod'), new Response('body!'), new Response('b0dy'),
    new Response('body', { headers: { 'set-cookie': 'a=b' } })]) {
    env.ASSETS.fetch = () => response;
    const res = await send(allowed);
    assert.equal(res.status, 503);
    assert.equal(await res.text(), '');
  }
});

const origin = 'https://verdictgames-catalogue-pilot.example.workers.dev';
function scoped() {
  const { scope, env } = setup();
  const startsAt = scope.capturedAt;
  const window = { origin, startsAt, endsAt: startsAt + 900000 };
  const input = { ...scope, index: { '/game/example': {} }, window };
  const receipt = pilotWindowReceipt(input);
  env.GENERATION = receipt.generation;
  return { env, input, receipt };
}

test('a scoped rehearsal admits only the exact host and independently bound assets', async () => {
  const { input, env, receipt } = scoped();
  const worker = offlinePilotAccess(input);
  let calls = 0;
  env.ASSETS.fetch = url => {
    assert.equal(url, origin + path);
    calls++;
    return new Response('body');
  };
  for (const other of ['https://pilot.invalid', 'https://www.verdict.games', origin + '.example.org',
    origin.replace('//', '//preview-'), origin.replace('https:', 'http:'), origin + ':8443']) {
    const req = new Request(other + path, { headers: { 'x-forwarded-host': new URL(origin).host } });
    assert.equal((await worker.fetch(req, env, allowed)).status, 404);
  }
  const req = new Request(origin + path);
  assert.equal((await worker.fetch(req, env, {})).status, 403);
  for (const changes of [
    { files: { [path]: { length: 4, sha: sha('else') } } },
    { window: { ...input.window, endsAt: receipt.endsAt - 1 } },
    { window: { ...input.window, origin: origin.replace('example', 'other') } },
    { audience: '2'.repeat(64) },
  ]) {
    const altered = { ...input, ...changes };
    assert.notEqual(pilotWindowReceipt(altered).generation, receipt.generation);
    const test = offlinePilotAccess(altered);
    const response = await test.fetch(new Request(altered.window.origin + path), env,
      { access: { aud: altered.audience } });
    assert.equal(response.status, 503);
  }
  assert.equal(calls, 0);
  assert.equal(await (await worker.fetch(req, env, allowed)).text(), 'body');
  assert.equal(calls, 1);
});

test('a short pilot cannot be extended or outlive the source, even during asset reads', async t => {
  const { input, env, receipt } = scoped();
  const { startsAt, endsAt } = receipt;
  assert.throws(() => pilotWindowReceipt(setup().scope));
  for (const change of [
    { origin: 'https://www.verdict.games' }, { origin: origin + '/' }, { startsAt: startsAt - 1 },
    { endsAt: endsAt + 1 }, { endsAt: startsAt }, { startsAt: startsAt + 21600000, endsAt: startsAt + 21600001 },
  ]) assert.throws(() => pilotWindowReceipt({ ...input, window: { ...input.window, ...change } }));
  const worker = offlinePilotAccess(input);
  const clock = t.mock.method(Date, 'now', () => startsAt - 1);
  let calls = 0;
  env.ASSETS.fetch = () => {
    calls++;
    clock.mock.mockImplementation(() => endsAt);
    return new Response('body');
  };
  const get = () => worker.fetch(new Request(origin + path), env, allowed);
  assert.equal((await get()).status, 503);
  assert.equal(calls, 0);
  clock.mock.mockImplementation(() => startsAt);
  const late = await get();
  assert.equal(late.status, 503);
  assert.equal(await late.text(), '');
  assert.equal((await get()).status, 503);
  assert.equal(calls, 1);
});

test('a reviewed window serves only after a fresh ledger check, including conditional reads', async t => {
  const { input, env } = scoped();
  const route = '/game/example';
  const body = 'htmlflight';
  input.index[route] = { length: body.length, sha: sha(body), parts: ['html', 'flight'], offsets: [0, 4, 10] };
  const receipt = pilotWindowReceipt(input);
  const worker = offlinePilotAccess(input);
  const gate = offlinePublicationGate(receipt);
  let calls = 0;
  let unavailable = false;
  const clock = t.mock.method(Date, 'now', () => receipt.startsAt);
  const ledger = {
    VERDICT_VISIBILITY_ACCESS: 'a'.repeat(64),
    VERDICT_VISIBILITY_ENDPOINT:
      'https://verdictgames-withdrawal-ledger-rehearsal.yogeshvadivel456.workers.dev/internal/visibility',
    LEDGER: {
      fetch(url, options) {
        calls++;
        if (unavailable) throw Error('offline');
        const headers = new Headers(options.headers);
        return new Response(null, { status: 204, headers: {
          'cache-control': 'private, no-store',
          'x-visibility-epoch': String(epoch),
          'x-visibility-exclusions': visibilityExclusions,
          'x-visibility-challenge': headers.get('x-visibility-challenge'),
        } });
      },
    },
  };
  env.GENERATION = receipt.generation;
  env.GATE = { fetch: (url, options) => gate.fetch(new Request(url, options), ledger) };
  env.ASSETS.fetch = () => new Response(body);
  const get = headers => worker.fetch(new Request(origin + route, { headers }), env, allowed);
  assert.equal(await (await get({ cookie })).text(), 'html');
  assert.equal(await (await get({ rsc: '1' })).text(), 'flight');
  unavailable = true;
  const denied = await get({ 'if-none-match': '*' });
  assert.equal(denied.status, 503);
  assert.equal(await denied.text(), '');
  unavailable = false;
  clock.mock.mockImplementation(() => receipt.endsAt);
  assert.equal((await get()).status, 503);
  assert.equal(calls, 3);
});

test('Access app cookies are stripped only after the platform admits the exact audience', async () => {
  const { send, env } = setup();
  let reads = 0;
  env.ASSETS.fetch = (url, options) => {
    assert.equal(url, 'https://pilot.invalid' + path);
    assert.equal(options.headers, undefined);
    reads++;
    return new Response('body');
  };
  const csrf = 'CF_AppSession=test%2Fvalue==';
  const binding = 'CF_Binding=local.test';
  for (const value of [csrf, binding, cookie + '; ' + cookie, cookie + '; ' + csrf + '; ' + csrf,
    cookie + '; CF_AppSession=', cookie + '; CF_Session=test', cookie + '; CF_AppSession=bad, session=x',
    cookie + '; CF_AppSession=bad value', cookie + '; ' + csrf + '; ' + binding + '; session=x',
    cookie + '; CF_Binding=' + 'x'.repeat(8192), cookie + '; sb-auth-token=private']) {
    assert.equal((await send(allowed, { cookie: value })).status, 503);
  }
  for (const value of [cookie + '; ' + csrf, binding + '; ' + cookie, [csrf, cookie, binding].join('; ')]) {
    assert.equal((await send({}, { cookie: value })).status, 403);
    assert.equal((await send({access:{aud:'wrong'}}, { cookie: value })).status, 403);
    assert.equal((await send(allowed, { cookie: value })).status, 200);
  }
  assert.equal(reads, 3);
});
