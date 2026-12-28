import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync, gunzipSync } from 'node:zlib';
import { catalogueRouter } from './catalogue-router.mjs';

const origin = 'https://www.verdict.games';
const path = '/game/stellaris';
const generation = '5'.repeat(64);
const deployment = 'vgcat-' + 'a'.repeat(32);
const env = {
  PUBLIC_GENERATION: generation,
  ACTIVE_GENERATION: generation,
  FLIGHT_GENERATION: generation,
};
const security = {
  'Content-Security-Policy': "default-src 'self'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Strict-Transport-Security': 'max-age=300',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=()',
};
const flight = { rsc: '1', 'x-deployment-id': deployment };
function request(headers = {}, encoding = 'br, gzip', suffix = '', method = 'GET') {
  const req = new Request(origin + path + suffix, { headers, method });
  return Object.assign(req, { cf: { clientAcceptEncoding: encoding } });
}
function reply(req) {
  const rsc = req.headers.has('rsc');
  return new Response(gzipSync(rsc ? 'flight' : 'document'), {
    headers: {
      'content-encoding': 'gzip',
      'content-type': rsc ? 'text/x-component' : 'text/html; charset=utf-8',
      'cache-control': 'private, no-store',
      'x-robots-tag': 'noindex',
      'server-timing': 'verdict-pilot;desc="' + generation + '"',
    },
  });
}
function setup(fetch = reply, expires = Date.now() + 60000, hasPicker) {
  const dynamic = [],
    packed = [];
  const route = catalogueRouter({
    origin,
    routes: { [path]: 'entry' },
    hasPicker,
    generation,
    expires,
    deployment,
    security,
    dynamic(req) {
      dynamic.push(req);
      return new Response('dynamic');
    },
    pilot: {
      fetch(req) {
        packed.push(req);
        return fetch(req);
      },
    },
  });
  return { get: (req, flags = env) => route(req, flags), dynamic, packed };
}

test('only explicitly gzip-capable anonymous clients get compressed bytes', async () => {
  const { get, packed, dynamic } = setup();
  for (const [headers, body] of [
    [{}, 'document'],
    [flight, 'flight'],
  ]) {
    const res = await get(request({ ...headers, 'x-test': 'secret' }, 'gzip;q=0.5, br'));
    assert.equal(res.headers.get('content-encoding'), 'gzip');
    assert.equal(res.headers.get('x-nextjs-deployment-id'), deployment);
    assert.equal(res.headers.get('x-robots-tag'), body === 'document' ? null : 'noindex');
    assert.equal(res.headers.get('content-security-policy'), security['Content-Security-Policy']);
    assert.equal(gunzipSync(await res.arrayBuffer()).toString(), body);
    assert.equal(packed.at(-1).headers.get('accept-encoding'), 'gzip');
    assert(!packed.at(-1).headers.has('x-test'));
  }
  assert.equal(dynamic.length, 0);
});

test('send unmodified Next requests to their own origin before selection', async () => {
  const { get, packed, dynamic } = setup();
  const requests = [
    ...['', '*', 'br', 'gzip;q=0', 'gzip;q=0.000', 'gzip, gzip;q=0', 'gzip;q=1.5'].map((encoding) =>
      request({ 'accept-encoding': 'gzip' }, encoding),
    ),
    ...['authorization', 'range', 'cookie', 'next-action', 'x-prerender-revalidate', 'x-vg-origin'].map(
      (name) => request({ [name]: 'present' }),
    ),
    request({ 'x-verdict-history': 'nonce' }, '', '', 'HEAD'),
    request({ rsc: '1', 'x-deployment-id': 'vercel' }),
    request({}, 'gzip', '?tab=reviews'),
    request({}, 'gzip', '', 'POST'),
    request({}, 'gzip', '-unknown'),
  ];
  for (const req of requests) {
    assert.equal(await (await get(req)).text(), 'dynamic');
    assert.equal(dynamic.at(-1), req);
  }
  assert.equal(packed.length, 0);
});

test('never mix incompatible Flight clients, including on rollback', async () => {
  const { get, dynamic, packed } = setup();
  for (const req of [
    request(flight, 'identity'),
    request({ ...flight, cookie: 'session=a' }),
    request({ ...flight, 'x-deployment-id': 'vgcat-retired' }),
    request(flight, 'gzip', '?page=3'),
  ])
    assert.equal((await get(req)).status, 409);
  for (const key of Object.keys(env)) {
    const flags = { ...env, [key]: 'off' };
    assert.equal((await get(request(flight), flags)).status, 409);
    assert.equal(await (await get(request(), flags)).text(), 'dynamic');
  }
  assert.equal(packed.length, 0);
  assert.equal(dynamic.length, 3);
});

test('packaged restoration requires live matching revision and generation even without gzip', async () => {
  const headers = { 'x-verdict-history': crypto.randomUUID(), 'x-verdict-pilot-generation': generation };
  const valid = {
    ...headers,
    'x-verdict-revision': '4.' + '9'.repeat(64),
    'cache-control': 'private, no-store',
  };
  const head = (extra = {}) => request({ ...headers, ...extra }, '', '', 'HEAD');
  const { get, dynamic, packed } = setup(() => new Response(null, { status: 204, headers: valid }));
  assert.equal((await get(head())).status, 204);
  const changed = await get(head({ cookie: 'session=a' }));
  assert.equal(changed.status, 409);
  assert.equal(changed.headers.get('x-verdict-reload'), generation);
  assert.equal(packed.at(-1).headers.has('cookie'), false);
  for (const key of ['authorization', 'range', 'sec-fetch-site', 'rsc'])
    assert.equal((await get(head({ cookie: 'session=a', [key]: 'other' }))).status, 503);
  assert.equal(packed.length, 2);
  assert.equal((await get(head({ 'x-verdict-pilot-generation': 'old' }))).status, 503);
  assert.equal((await get(head(), {})).status, 503);
  assert.equal(dynamic.length, 0);
  for (const name of Object.keys(valid)) {
    const invalid = setup(
      () => new Response(null, { status: 204, headers: { ...valid, [name]: 'incorrect' } }),
    );
    assert.equal((await invalid.get(head())).status, 503);
    assert.equal((await invalid.get(head({ cookie: 'session=a' }))).status, 503);
    assert.equal(invalid.dynamic.length, 0);
  }
});

test('private origin failures cannot trigger a dynamic retry or a cacheable response', async () => {
  for (const fetch of [
    () => {
      throw Error('visibility');
    },
    () => new Response(null, { status: 503 }),
    ...[
      'location',
      'set-cookie',
      'content-encoding',
      'server-timing',
      'cache-control',
      'x-robots-tag',
      'content-type',
    ].map((name) => (req) => {
      const r = reply(req);
      r.headers.set(name, 'unexpected');
      return r;
    }),
  ]) {
    const { get, dynamic } = setup(fetch);
    const res = await get(request());
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.equal(dynamic.length, 0);
  }
  const { get, dynamic } = setup();
  for (const url of [origin + '/' + '9'.repeat(64) + '.bin', 'https://other.invalid' + path])
    assert.equal((await get(new Request(url))).status, 404);
  assert.equal(dynamic.length, 0);
});

test('only the exact anonymous single picker can use its own game pack', async () => {
  const selected = '/compare?g1=stellaris';
  const picker = (target = selected, headers = {}) =>
    Object.assign(new Request(origin + target, { headers }), { cf: { clientAcceptEncoding: 'gzip' } });
  const { get, packed, dynamic } = setup(reply, undefined, (key) => key === path);
  assert.equal((await get(picker())).status, 200);
  assert.equal(packed[0].url, 'https://pilot.invalid/game/stellaris?picker');
  for (const req of [
    picker(selected + '&g2=example'), picker(selected + '&g1=x'), picker('/compare?g1=%73tellaris'),
    picker('/compare?g1=missing'), picker(selected, { cookie: 'session=fixture' }),
    picker(selected, { authorization: 'fixture' }), picker(selected, { rsc: '1' }),
    picker(path + '?picker'), picker('/compare/stellaris'),
  ]) {
    await get(req);
    assert.equal(dynamic.at(-1), req);
  }
  assert.equal((await get(picker(selected, flight))).status, 409);
  assert.equal(await (await get(picker(), {})).text(), 'dynamic');
  assert.equal(await (await setup().get(picker())).text(), 'dynamic');
  assert.equal(packed.length, 1);
});

test('Compare restoration admits the selected game only while the same picker is available', async () => {
  const headers = { 'x-verdict-history': crypto.randomUUID(), 'x-verdict-pilot-generation': generation };
  const head = suffix => new Request(origin + '/compare' + suffix, { method: 'HEAD', headers });
  const reply = () => new Response(null, { status: 204, headers: {
    ...headers, 'x-verdict-revision': '4.' + '9'.repeat(64), 'cache-control': 'private, no-store',
  } });
  const { get, packed, dynamic } = setup(reply, undefined, key => key === path);
  assert.equal((await get(head('?g1=stellaris'))).status, 204);
  assert.equal(packed[0].url, 'https://pilot.invalid/game/stellaris?picker');
  for (const query of ['', '?g1=missing', '?g1=stellaris&g2=other', '?g1=stellaris&token=test']) {
    assert.equal((await get(head(query))).status, 503);
  }
  assert.equal((await setup(reply).get(head('?g1=stellaris'))).status, 503);
  assert.equal(packed.length, 1);
  assert.equal(dynamic.length, 0);
});

test('a new generation verifies current visibility before requesting a covered reload', async () => {
  const old = 'e'.repeat(64);
  const nonce = crypto.randomUUID();
  const req = request({ 'x-verdict-history': nonce, 'x-verdict-pilot-generation': old }, '', '', 'HEAD');
  const approved = setup(input => {
    assert.equal(input.headers.get('x-verdict-pilot-generation'), generation);
    return new Response(null, { status: 204, headers: {
      'x-verdict-history': nonce, 'x-verdict-pilot-generation': generation,
      'x-verdict-revision': '4.' + 'a'.repeat(64), 'cache-control': 'private, no-store',
    } });
  });
  const res = await approved.get(req);
  assert.equal(res.status, 409);
  assert.equal(res.headers.get('x-verdict-reload'), old);
  assert.equal(res.headers.get('x-verdict-history'), nonce);
  assert.equal(approved.packed.length, 1);
  assert.equal(approved.dynamic.length, 0);
  const denied = setup(() => new Response(null, { status: 404 }));
  assert.equal((await denied.get(req)).headers.has('x-verdict-reload'), false);
  assert.equal(denied.dynamic.length, 0);
});

test('expired documents can only request a reload through an independent positive origin check', async () => {
  const nonce = crypto.randomUUID();
  const req = request({ 'x-verdict-history': nonce, 'x-verdict-pilot-generation': generation }, '', '', 'HEAD');
  for (const code of [204, 401, 403, 404, 429, 503, 'offline', 'stale', 'cookie']) {
    let checks = 0;
    const route = catalogueRouter({ origin, routes: { [path]: true }, generation, deployment, security,
      expires: Date.now() - 1, pilot: { fetch: () => assert.fail('expired asset read') },
      dynamic(check) {
        checks++;
        assert.equal(check.method, 'HEAD');
        assert.equal(check.url, origin + path);
        assert.equal(check.redirect, 'manual');
        assert.equal(check.headers.has('x-verdict-pilot-generation'), false);
        if (code === 'offline') throw Error('offline');
        return new Response(null, { status: typeof code === 'number' ? code : 204, headers: {
          'x-verdict-history': code === 'stale' ? crypto.randomUUID() : nonce,
          'x-verdict-revision': '4.' + 'f'.repeat(64), 'cache-control': 'private, no-store',
          ...(code === 'cookie' && { 'set-cookie': 'bad' }),
        } });
      },
    });
    const response = await route(req, env);
    assert.equal(checks, 1);
    assert.equal(response.status, code === 204 ? 409 : 503);
    assert.equal(response.headers.has('x-verdict-reload'), code === 204);
    assert.equal(response.body, null);
  }
});

test('private readback never reaches the origin when the generation expires or compatibility fails', async () => {
  const { get, dynamic } = setup(reply, Date.now() - 1);
  const flags = { ...env, PRIVATE_READBACK: true };
  const history = { 'x-verdict-pilot-generation': generation, 'x-verdict-history':crypto.randomUUID() };
  for (const req of [request(history, '', '', 'HEAD'), request(), request({cookie:'session=test'})])
    assert.equal((await get(req, flags)).status, 503);
  assert.equal(dynamic.length, 0);
});
