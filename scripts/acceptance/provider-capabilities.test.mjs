import { test } from 'node:test';
import assert from 'node:assert/strict';
import { observe } from './provider-capabilities.mjs';
const env = {
  TWITCH_CLIENT_ID: 'private-sample-id',
  TWITCH_CLIENT_SECRET: 'private-secret',
  RAWG_API_KEY: 'private-key',
};
const wait = async (ms) => assert.ok(ms >= 350);
test('checks exact Steam identity before extra queries and reports only fixed aggregate fields', async () => {
  const replies = [
    { access_token: 'private-token' },
    [{ id: 2 }, { id: 10 }, { id: 42 }],
    [
      {
        id: 113112,
        external_games: [{ external_game_source: { name: 'Steam' }, uid: '1145360' }],
        platforms: [6],
        release_dates: [{ date: 100, platform: 6 }],
      },
      { id: 14593, external_games: [{ external_game_source: { name: 'Other' }, uid: '367520' }] },
    ],
    [{ game_id: 113112, hastily: 420, count: 1, updated_at: Math.floor(Date.now()/1000)-172800 }],
    [{ game_id: 113112, popularity_type: 2, value: 1, calculated_at: 100 }],
    { id: 274755, slug: 'hades-2018', added_by_status: { toplay: 5 }, developers: [{ name: 'private-text' }] },
  ];
  const hosts = [];
  const result = await observe(
    env,
    async (url, init) => {
      const host = new URL(url).hostname;
      hosts.push(host);
      assert.equal(init.redirect, 'error');
      if (host === 'api.rawg.io') {
        assert.equal(init.method, undefined);
        assert.equal(init.headers, undefined);
      }
      if (host === 'api.igdb.com') {
        assert.ok(!url.includes('private'));
        assert.equal(init.headers.Authorization, 'Bearer private-token');
        if (url.includes('game_time') || url.includes('primitives'))
          assert.ok(init.body.includes('(113112)'));
      }
      return Response.json(replies.shift());
    },
    wait,
  );
  assert.deepEqual(hosts, ['id.twitch.tv', ...Array(4).fill('api.igdb.com'), 'api.rawg.io']);
  assert.equal(result.calls, 6);
  assert.equal(result.coverage.dated, 1);
  assert.equal(result.exact, 1);
  assert.equal(result.times.hastily, 1);
  assert.deepEqual(result.timeAgeDays,[2]);
  assert.equal(result.timeWithFiveSubmissions,0);
  assert.equal(result.rawgAgeDays,null);
  assert.equal(result.intent, true);
  assert.deepEqual(result.signals, [{ type: 2, observed: 1, within48h: 0 }, { type: 10, observed: 0, within48h: 0 }]);
  assert.ok(!JSON.stringify(result).includes('private'));
});
test('no retries on quota, no secret-bearing exception output, no reads without credentials', async () => {
  const r = await observe(
    env,
    async (u) => {
      if (u.includes('twitch.tv')) return new Response('private-fixture', { status: 429 });
      throw Error(u);
    },
    wait,
  );
  assert.equal(r.calls, 2);
  assert.equal(r.checks.oauth.status, 429);
  assert.ok(!r.igdb && !r.rawg && !JSON.stringify(r).includes('private'));
  assert.equal((await observe({}, () => assert.fail('network'), wait)).calls, 0);
});
test('a wrong identity cannot qualify metadata or request additional signals', async () => {
  const replies = [
    { access_token: 'private-token' },
    [{ id: 1 }],
    [{ id: 113112, external_games: [{ external_game_source: { name: 'Steam' }, uid: '367520' }] }],
    { id: 274755, slug: 'hades' },
  ];
  const r = await observe(env, async () => Response.json(replies.shift()), wait);
  assert.equal(r.calls, 4);
  assert.equal(r.exact, 0);
  assert.ok(!r.igdb && !r.rawg);
});
