import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { migrationDigest } from './reconcile-current-data.mjs';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const slug = /^[a-z0-9-]{1,100}$/;
const sha256 = /^[0-9a-f]{64}$/;
export const gameApiAssetPath = /^game-api-assets\/([a-z0-9-]{1,100})\/(related|system-requirements)\.json$/;
const maxBytes = 128 * 1024;
const hash = value => createHash('sha256').update(value).digest('hex');

function gameIndex(games) {
  assert.ok(Array.isArray(games) && games.length <= 20_000, 'Invalid public game inventory');
  const byId = new Map(games.map(game => [game.id, game]));
  assert.ok(byId.size === games.length && new Set(games.map(game => game.slug)).size === games.length &&
    games.every(game => uuid.test(game.id) && slug.test(game.slug)), 'Ambiguous public game inventory');
  return byId;
}

export function prepareGameApiAssets({ projection, receipt, ids, rank, steam = [], parseRequirements, now, expiresAt }) {
  const byId = gameIndex(projection.games);
  const projectionDigest = migrationDigest(projection);
  assert.ok(receipt.before === projection.before && receipt.projectionDigest === projectionDigest &&
    receipt.visibleIdentitySha256 === migrationDigest(projection.games.map(game => [game.id, game.slug]).sort()),
  'Game API input differs from the materialized projection');
  assert.ok(Array.isArray(ids) && ids.length <= byId.size && new Set(ids).size === ids.length &&
    ids.every(id => byId.has(id)) && Number.isSafeInteger(now) && Number.isSafeInteger(expiresAt) &&
    expiresAt > now && expiresAt - now <= 24 * 60 * 60 * 1000, 'Invalid game API scope or expiry');
  assert.ok(Array.isArray(steam) && steam.length <= ids.length, 'Steam evidence exceeds the chosen cohort');

  const files = {};
  const assets = new Map();
  const put = (game, kind, body, until = expiresAt) => {
    const path = `game-api-assets/${game.slug}/${kind}.json`;
    const bytes = JSON.stringify(body);
    assert.ok(!assets.has(path) && Buffer.byteLength(bytes) <= maxBytes, 'Duplicate or oversized game API asset');
    assets.set(path, bytes);
    files[path] = { id: game.id, sha256: hash(bytes), expiresAt: until };
  };
  const selected = new Set(ids);
  const ranked = new Map(rank(projection.games, now, selected));
  assert.equal(ranked.size, selected.size, 'Related Games cohort is incomplete');
  for (const id of selected) {
    const game = byId.get(id);
    const pools = ranked.get(id);
    assert.ok(pools && ['all', 'quality'].every(key => Array.isArray(pools[key]) && pools[key].length <= 12 &&
      new Set(pools[key].map(card => card.id)).size === pools[key].length && pools[key].every(card =>
        card.id !== id && byId.get(card.id)?.slug === card.slug)), 'Related Games contains an unsupported identity');
    put(game, 'related', { all: pools.all, quality: pools.quality });
    if (!game.steam_app_id) put(game, 'system-requirements', { success: true, data: { requirements: null } });
  }
  for (const evidence of steam) {
    const game = byId.get(evidence.id);
    assert.ok(selected.has(evidence.id) && Number.isSafeInteger(evidence.appId) && evidence.appId > 0 &&
      game.steam_app_id === evidence.appId && evidence.response?.success === true &&
      evidence.response.data?.steam_appid === evidence.appId && evidence.response.data.type === 'game' &&
      Number.isSafeInteger(evidence.observedAt) && evidence.observedAt <= now &&
      now - evidence.observedAt < 7 * 24 * 60 * 60 * 1000, 'Unverified Steam system requirements');
    const until = Math.min(expiresAt, evidence.observedAt + 7 * 24 * 60 * 60 * 1000);
    put(game, 'system-requirements', { success: true, data: {
      title: game.title, steamAppId: game.steam_app_id, requirements: parseRequirements(evidence.response.data),
    } }, until);
  }
  return { assets, receipt: { projectionDigest, files } };
}

export function verifyGameApiAssets(receipt, gameInventory, hashes, projectionDigest, expiresAt) {
  const byId = gameIndex(gameInventory);
  const files = Object.entries(receipt?.files ?? {});
  assert.ok(files.length <= 20_000 && files.length === Object.keys(hashes).filter(path => gameApiAssetPath.test(path)).length &&
    receipt?.projectionDigest === projectionDigest, 'Game API assets lack the matching projection receipt');
  return files.map(([path, entry]) => {
    const [, key, kind] = gameApiAssetPath.exec(path) ?? [];
    assert.ok(kind && byId.get(entry.id)?.slug === key && sha256.test(entry.sha256) && hashes[path] === entry.sha256 &&
      Number.isSafeInteger(entry.expiresAt) && entry.expiresAt > 0 && entry.expiresAt <= expiresAt,
    'Game API asset differs from its certified identity or bytes');
    return [`/api/games/${key}/${kind}`, { file: `/${path}`, kind, slug: key, expiresAt: entry.expiresAt }];
  });
}

// Stage editorial separately until precommit protection covers editorial and author visibility.
export function preparePublishedEditorial(game, rows) {
  assert.ok(uuid.test(game.id) && slug.test(game.slug) && Array.isArray(rows) && rows.length <= 50,
    'Invalid published editorial export');
  const published = rows.filter(row => row.is_published === true);
  assert.ok(new Set(published.map(row => row.id)).size === published.length, 'Duplicate published editorial identity');
  const reviews = published.map(row => {
    const profile = row.profiles;
    assert.ok(row.game_id === game.id && uuid.test(row.id) && uuid.test(profile?.id) &&
      Number.isFinite(Date.parse(row.published_at)), 'Published editorial identity or date is incomplete');
    const result = {};
    for (const field of ['id', 'title', 'content', 'score', 'verdict_label', 'pros', 'cons', 'playtime_hours',
      'platform_played', 'version_reviewed', 'is_featured', 'published_at']) {
      const value = row[field];
      const scalar = item => item === null || ['string', 'number', 'boolean'].includes(typeof item);
      assert.ok(scalar(value) || (['pros', 'cons'].includes(field) && Array.isArray(value) &&
        value.every(item => typeof item === 'string')), 'Unsupported published editorial field');
      result[field] = value;
    }
    const { id, username, display_name, avatar_url } = profile;
    assert.ok(typeof username === 'string' && [display_name, avatar_url].every(value => value === null || typeof value === 'string'),
      'Invalid public editorial author fields');
    return { ...result, profiles: { id, username, display_name, avatar_url }, games: {} };
  }).sort((a, b) => Number(b.is_featured) - Number(a.is_featured) || Date.parse(b.published_at) - Date.parse(a.published_at));
  const response = { success: true, data: { reviews } };
  assert.ok(Buffer.byteLength(JSON.stringify(response)) <= maxBytes, 'Published editorial exceeds the response budget');
  return response;
}
