import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { edgePreviewConfig } from './prepare-vercel-edge-preview.mjs';

const base = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));

test('only the two exact public feed paths are routed and only for reads', () => {
  const { routes, ...defaultConfig } = edgePreviewConfig(base);
  assert.deepEqual({ ...defaultConfig, routes:base.routes }, base);
  assert.deepEqual(base.routes,[{src:'^/__vg_catalogue_origin_declaration$',status:404,
    env:['VERDICT_CATALOGUE_ORIGIN_KEY']}]);
  assert.ok(!JSON.stringify(routes).includes('VERDICT_CATALOGUE_ORIGIN_KEY'));
  assert.deepEqual(routes.map(route => route.src), ['^/api/gx/deals$', '^/api/gx/news/feed$']);
  for (const route of routes) {
    assert.deepEqual(route.methods, ['GET', 'HEAD']);
    assert.equal(route.dest, 'https://www.verdict.games' + route.src.slice(1, -1));
    assert.equal(new RegExp(route.src).test('/api/auth/me'), false);
    assert.equal(new RegExp(route.src).test('/api/gx/deals/snapshot'), false);
  }
});

test('the upstream request excludes credentials and responses cannot set cookies or cache', () => {
  for (const route of edgePreviewConfig(base).routes) {
    const deletes = type => route.transforms.filter(rule => rule.type === type && rule.op === 'delete')
      .map(rule => rule.target.key);
    assert.deepEqual(deletes('request.headers'), [
      'authorization', 'proxy-authorization', 'cookie',
      'x-vercel-protection-bypass', 'x-vercel-set-bypass-cookie',
    ]);
    assert.deepEqual(deletes('response.headers'), ['set-cookie']);
    for (const key of ['cache-control', 'cdn-cache-control', 'vercel-cdn-cache-control']) {
      assert(route.transforms.some(rule => rule.target.key === key && rule.args === 'private, no-store'));
    }
  }
});

test('refuses conflicting routing, automatic deployment or scheduled mutations', () => {
  for (const change of [{ routes: [] }, {routes:[{...base.routes[0],dest:'https://other.invalid'}]},
    {routes:[{...base.routes[0],env:['OTHER']}]}, { rewrites: [] }, { proxy: {} },
    { git: { deploymentEnabled: true } }, { crons: [{ path: '/api/cron', schedule: '0 0 * * *' }] }]) {
    assert.throws(() => edgePreviewConfig({ ...base, ...change }), /Review the default/);
  }
});

test('optional discovery routes require the explicit public marker and reject sensitive headers', () => {
  const { routes } = edgePreviewConfig(base, { discovery: true });
  const catalogue = routes.slice(2);
  assert.deepEqual(catalogue.map(route => route.src), ['^/api/search$', '^/api/rawg/lists$']);
  for (const route of catalogue) {
    assert.deepEqual(route.methods, ['GET']);
    assert.deepEqual(route.has.filter(condition => condition.type !== 'host'),
      [{ type: 'header', key: 'x-verdict-public', value: 'discovery' }]);
    assert.deepEqual(route.missing.map(item => item.key), [
      'authorization', 'proxy-authorization', 'next-action',
      'x-http-method-override', 'x-verdict-publication-projection',
    ]);
    assert.deepEqual(route.transforms, routes[0].transforms);
  }
});

test('preview rewrites cannot feed production hostnames back to themselves', () => {
  const { routes } = edgePreviewConfig(base, { discovery: true });
  for (const route of routes) {
    const host = route.has.find(condition => condition.type === 'host');
    assert(host);
    const matches = new RegExp(host.value);
    assert(matches.test('verdict-games-7hx7jcnwg-verdict-games-team.vercel.app'));
    for (const excluded of ['verdict.games', 'www.verdict.games', 'edge.verdict.games',
      'verdict-games-team.vercel.app', 'verdict-games-7hx7jcnwg-verdict-games-team.vercel.app.example.com']) {
      assert(!matches.test(excluded), excluded);
    }
  }
});
