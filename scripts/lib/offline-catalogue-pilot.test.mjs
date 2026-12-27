import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { catalogueRevision } from '../../src/lib/catalogue-revision.mjs';
import { offlineCataloguePilot } from './offline-catalogue-pilot.mjs';

const hash = (b) => createHash('sha256').update(b).digest('hex');
const path = '/game/fixture';
function setup(time = Date.now() - 500) {
  const parts = ['html', 'flight', '/_head'];
  const bodies = ['document', 'flight', 'head'];
  const data = bodies.join('');
  const index = {
    [path]: {
      length: data.length,
      sha: hash(data),
      parts,
      offsets: [0, 8, 14, 18],
    },
  };
  const worker = offlineCataloguePilot(index, time);
  const calls = [];
  const env = {
    GENERATION: hash(JSON.stringify([catalogueRevision, time, index])),
    ASSETS: {
      async fetch(url, opts) {
        calls.push('asset');
        assert.equal(opts.redirect, 'manual');
        assert.equal(url, 'https://pilot.invalid/' + hash(data) + '.bin');
        return new Response(data);
      },
    },
    GATE: {
      async fetch(url, opts) {
        calls.push('decision');
        assert.equal(opts.redirect, 'manual');
        const headers = {
          ...opts.headers,
          'cache-control': 'private, no-store',
          'x-fresh-until': String(time + 21600000),
        };
        return new Response(null, { status: 204, headers });
      },
    },
  };
  const send = (headers = {}, method = 'GET', url = path) =>
    worker.fetch(
      new Request('https://pilot.invalid' + url, { method, headers }),
      env,
    );
  return { send, env, index, calls };
}
test('fresh authorization for every body, including a repeated conditional request', async () => {
  const { calls, send, index } = setup();
  index[path].offsets[1] = 3;
  for (const [headers, expected] of [
    [{}, 'document'],
    [{ 'if-none-match': '*' }, 'document'],
    [{ rsc: '1' }, 'flight'],
    [{ rsc: '1', 'next-router-segment-prefetch': '/_head' }, 'head'],
  ]) {
    const res = await send(headers);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.equal(await res.text(), expected);
  }
  assert.deepEqual(calls, Array(4).fill(['asset', 'decision']).flat());
});
test('history checks require a matching document and a new decision without retrieving an asset', async () => {
  const { env, send, calls } = setup();
  const token = randomUUID(),
    h = { 'x-verdict-history': token, 'x-verdict-pilot-generation': env.GENERATION };
  const res = await send(h, 'HEAD');
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('x-verdict-history'), token);
  assert.equal(res.headers.get('x-verdict-revision'), catalogueRevision);
  assert.equal(res.headers.get('x-verdict-pilot-generation'), env.GENERATION);
  assert.deepEqual(calls, ['decision']);
  env.GATE.fetch = async () => new Response(null, { status: 503 });
  assert.equal((await send(h, 'HEAD')).status, 503);
});
test('a later capture with identical routes and revision cannot approve history from the previous generation', async () => {
  const now = Date.now();
  const a = setup(now - 2000);
  const b = setup(now - 1000);
  const html = await a.send();
  assert.equal(html.headers.get('server-timing'), `verdict-pilot;desc="${a.env.GENERATION}"`);
  assert.equal(await html.text(), 'document');
  assert.equal((await a.send({rsc:'1'})).headers.has('server-timing'), false);
  assert.notEqual(a.env.GENERATION, b.env.GENERATION);
  for (const generation of [undefined, a.env.GENERATION, 'malformed']) {
    const res = await b.send({
      'x-verdict-history': randomUUID(),
      ...(generation && {'x-verdict-pilot-generation':generation}),
    }, 'HEAD');
    assert.equal(res.status, 503);
    assert.equal(res.headers.has('x-verdict-history'), false);
    assert.equal(res.headers.has('x-verdict-pilot-generation'), false);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
  }
  assert.deepEqual(b.calls, []);
  assert.equal((await b.send({
    'x-verdict-history': randomUUID(), 'x-verdict-pilot-generation': b.env.GENERATION,
  }, 'HEAD')).status, 204);
  assert.deepEqual(b.calls, ['decision']);
});
test('closed on withdrawal during asset retrieval, expiry, wrong path or wrong generation', async () => {
  for (const key of [
    'x-verdict-revision',
    'x-generation',
    'x-path',
    'x-challenge',
    'x-fresh-until',
    'cache-control',
    'set-cookie',
  ]) {
    const { env, send } = setup();
    const load = env.ASSETS.fetch,
      check = env.GATE.fetch;
    env.ASSETS.fetch = async (...args) => {
      const res = await load(...args);
      env.GATE.fetch = async (...params) => {
        const decision = await check(...params);
        decision.headers.set(key, 'changed');
        return decision;
      };
      return res;
    };
    const res = await send();
    assert.equal(res.status, 503);
    assert.equal(await res.text(), '');
  }
  for (const time of [Date.now() - 21600001, Date.now() + 60000]) {
    const { send, calls } = setup(time);
    assert.equal((await send()).status, 503);
    assert.deepEqual(calls, []);
  }
});
test('no authenticated requests, raw packs or unrecognized representations', async () => {
  const { env, calls, send, index } = setup();
  for (const h of [
    { authorization: 'fixture' },
    { cookie: 'session=fixture' },
    { range: 'bytes=1-2' },
    { 'next-action': 'fixture' },
  ])
    assert.equal((await send(h)).status, 503);
  assert.equal(
    (await send({}, 'GET', '/' + index[path].sha + '.bin')).status,
    404,
  );
  assert.equal(
    (await send({ rsc: '1', 'next-router-segment-prefetch': 'flight' })).status,
    404,
  );
  assert.equal((await send({}, 'POST')).status, 404);
  assert.deepEqual(calls, []);
  env.ASSETS.fetch = async () => new Response('invalid');
  assert.equal((await send()).status, 503);
  assert.deepEqual(calls, []);
});
