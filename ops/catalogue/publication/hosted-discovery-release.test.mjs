import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectDiscoveryIdentity } from './hosted-discovery-release.mjs';

const now = Date.parse('2026-12-05T15:00:00Z');
const proposal = (id, fields = {}) => ({
  id,
  finished_at: new Date(now - 1000),
  proof: {
    digest: 'a'.repeat(64),
    mappings: [['rawg', '1'], ['steam', '2']],
    record: {
      title: 'Fixture Game', slug: 'fixture-game', rawg_id: 1, steam_app_id: 2,
      developer: 'Fixture Studio', header_image: 'https://media.rawg.io/fixture.jpg', ...fields,
    },
  },
});

test('incomplete discovery evidence defers and the next qualified candidate can proceed', () => {
  const incomplete = [
    proposal('missing-developer', { developer: '' }),
    proposal('missing-artwork', { header_image: null }),
  ];
  assert.deepEqual(selectDiscoveryIdentity(incomplete, now), {
    outcome: 'discovery-deferred', proposalsChecked: 2, reasons: { 'missing-developer': 1, 'missing-artwork': 1 },
  });
  assert.equal(selectDiscoveryIdentity([...incomplete, proposal('ready')], now).runId, 'ready');
  assert.equal(selectDiscoveryIdentity([], now).outcome, 'discovery-deferred');
});

test('invalid evidence and recovery attempts without their originally qualified receipt fail closed', () => {
  const mismatch = proposal('mismatch', { steam_app_id: 3, developer: '' });
  const badArtwork = proposal('bad-artwork', { header_image: 'http://media.rawg.io/fixture.jpg' });
  assert.throws(() => selectDiscoveryIdentity([mismatch, proposal('ready')], now), /mappings do not agree/);
  assert.throws(() => selectDiscoveryIdentity([badArtwork], now), /artwork evidence is invalid/);
  assert.throws(() => selectDiscoveryIdentity([proposal('ready')], now, 'original'), /original receipt/);
  assert.throws(() => selectDiscoveryIdentity([proposal('original', { developer: '' })], now, 'original'), /qualified receipt/);
  assert.equal(selectDiscoveryIdentity([proposal('original')], now, 'original').runId, 'original');
  const expired = { ...proposal('expired'), finished_at: new Date(now - 24 * 3_600_000) };
  assert.equal(selectDiscoveryIdentity([expired], now).reasons['expired-proposal'], 1);
});

test('IGDB discovery preserves exact Steam and IGDB identities and has a separate UUID from RAWG', () => {
  const row = proposal('ready', { rawg_id: null, igdb_id: 1, release_date: '2026-12-09', release_status: 'upcoming',
    header_image: 'https://images.igdb.com/igdb/image/upload/t_screenshot_big/sc123.jpg',
    cover_image: 'https://images.igdb.com/igdb/image/upload/t_cover_big_2x/co123.jpg' });
  row.proof.mappings = [['igdb', '1'], ['steam', '2']];
  const result = selectDiscoveryIdentity([row], now);
  assert.equal(result.provider, 'igdb');
  assert.equal(result.game.igdb_id, 1);
  assert.equal(result.game.rawg_id, null);
  assert.equal(result.game.cover_image, row.proof.record.cover_image);
  assert.notEqual(result.game.id, selectDiscoveryIdentity([proposal('legacy')], now).game.id);
  assert.equal(selectDiscoveryIdentity([row], now, 'ready').game.id, result.game.id);
  row.proof.record.release_status = 'released';
  assert.equal(selectDiscoveryIdentity([row], now).reasons['ambiguous-release-status'], 1);
});

test('console discovery retains its verified storefront and never receives a fabricated Steam or RAWG identity', () => {
  const day = '2026-12-09';
  const row = proposal('ready', { rawg_id: null, igdb_id: 1, steam_app_id: null, steam_url: null, release_date: day,
    release_status: 'upcoming', platforms: ['Nintendo Switch 2'],
    console_store: { provider: 'nintendo', id: '70010000135071', url: 'https://www.nintendo.com/us/store/products/fixture-switch-2/',
      releaseDate: day, platform: 'Nintendo Switch 2' },
    header_image: 'https://images.igdb.com/igdb/image/upload/t_screenshot_big/sc123.jpg',
    cover_image: 'https://images.igdb.com/igdb/image/upload/t_cover_big_2x/co123.jpg' });
  row.proof.mappings = [['igdb', '1'], ['nintendo', '70010000135071']];
  const { game } = selectDiscoveryIdentity([row], now);
  assert.equal(game.steam_url, null);
  assert.equal(game.steam_app_id, null);
  assert.equal(game.rawg_id, null);
  assert.equal(game.console_store.id, '70010000135071');
  row.proof.record.platforms.push('PC');
  assert.throws(() => selectDiscoveryIdentity([row], now), /identity evidence is invalid/);
});
