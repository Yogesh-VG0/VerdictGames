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
