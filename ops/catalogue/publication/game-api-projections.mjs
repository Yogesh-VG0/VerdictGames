import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { migrationDigest } from './reconcile-current-data.mjs';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const slug = /^[a-z0-9-]{1,100}$/;
const sha256 = /^[0-9a-f]{64}$/;
export const gameApiAssetPath = /^game-api-assets\/([a-z0-9-]{1,100})\/(related|system-requirements)(-pack)?\.json$/;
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

// Keep each response independently expirable. Static Assets counts physical files,
// so a full catalogue cannot dedicate one file to every panel alongside the HTML.
export function packGameApiAssets({ assets, receipt }) {
  const packed = new Map();
  const files = {};
  const paths = [...assets.keys()].sort();
  assert.equal(paths.length, Object.keys(receipt.files).length);
  for (let offset = 0; offset < paths.length; offset += 4) {
    const file = paths[offset].replace('.json', '-pack.json');
    const members = [];
    const body = JSON.stringify(paths.slice(offset, offset + 4).map(path => {
      const [, , kind, nested] = gameApiAssetPath.exec(path) ?? [];
      const { id, expiresAt, sha256 } = receipt.files[path];
      const bytes = assets.get(path);
      assert.ok(kind && !nested && hash(bytes) === sha256 && Buffer.byteLength(bytes) <= maxBytes);
      members.push({ id, kind, expiresAt });
      return { id, kind, data: JSON.parse(bytes) };
    }));
    assert.ok(Buffer.byteLength(body) <= 4 * (maxBytes + 128));
    packed.set(file, body);
    files[file] = { sha256: hash(body), members };
  }
  return { assets: packed, receipt: { projectionDigest: receipt.projectionDigest, files } };
}

export function verifyGameApiAssets(receipt, gameInventory, hashes, projectionDigest, expiresAt) {
  const byId = gameIndex(gameInventory);
  const files = Object.entries(receipt?.files ?? {});
  assert.ok(files.length <= 20_000 && files.length === Object.keys(hashes).filter(path => gameApiAssetPath.test(path)).length &&
    receipt?.projectionDigest === projectionDigest, 'Game API assets lack the matching projection receipt');
  const seen = new Set();
  return files.flatMap(([path, entry]) => {
    const [, key, first, packed] = gameApiAssetPath.exec(path) ?? [];
    const members = packed ? entry.members : [{ ...entry, kind: first }];
    assert.ok(first && sha256.test(entry.sha256) && hashes[path] === entry.sha256 &&
      Array.isArray(members) && members.length >= 1 && members.length <= 4 &&
      byId.get(members[0].id)?.slug === key && members[0].kind === first,
    'Game API asset differs from its certified identity or bytes');
    return members.map(({ id, kind, expiresAt: until }, index) => {
      const name = byId.get(id)?.slug;
      const route = `/api/games/${name}/${kind}`;
      assert.ok(name && ['related', 'system-requirements'].includes(kind) &&
        Number.isSafeInteger(until) && until > 0 && until <= expiresAt && !seen.has(route) && seen.size < 20_000,
      'Invalid or duplicate game API identity or expiry');
      seen.add(route);
      return [route, { file: '/' + path, kind, slug: name, expiresAt: until,
        ...(packed && { index, id, count: members.length }) }];
    });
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

// Recompute the complete panel inventory from the sealed projection. A byte
// change requires a new asset checkpoint, never a keep-assets renewal.
// The signer separately verifies visibility, the release pair and routing.
export function regeneratePackedPanels({projection, receipt, rank, previous, hashes, now, expiresAt}) {
  assert.ok(Number.isSafeInteger(now) && Number.isSafeInteger(expiresAt) &&
    expiresAt > now + 3600000 && expiresAt > previous.expiresAt &&
    previous.gameApi?.length > 0, 'Insufficient panel renewal overlap');
  const {games} = projection;
  const fresh = packGameApiAssets(prepareGameApiAssets({
    projection, receipt, rank, ids:games.map(game => game.id), now, expiresAt,
  }));
  const gameApi = verifyGameApiAssets(fresh.receipt, games, hashes, receipt.projectionDigest, expiresAt);
  // Never extend a Steam observation. Only deterministic related rankings
  // and explicit null requirements for games without Steam are renewable.
  const identity = rows => rows.map(([route, {expiresAt: until, ...entry}]) => {
    assert.ok(Number.isSafeInteger(until) && until > 0);
    return [route, entry];
  });
  assert.ok(migrationDigest(identity(gameApi)) === migrationDigest(identity(previous.gameApi)),
    'Changed panel scope requires fresh publication');
  return {gameApi, receipt:fresh.receipt};
}
