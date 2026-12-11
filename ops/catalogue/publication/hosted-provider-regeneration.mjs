import assert from 'node:assert/strict';
import { migrationDigest } from './reconcile-current-data.mjs';
import { collectRegenerationEvidence } from './regenerate-provider-evidence.mjs';
import { isSteamPortraitArtwork, needsProviderPortrait, selectLandscapeArtwork } from '../../../src/lib/utils/artwork-policy.mjs';
import { isLegacySharedSteamListing } from '../../../src/lib/utils/steam-identity.mjs';
import { readQualifiedSteamPortrait } from '../../../scripts/lib/steam-portrait-artwork.mjs';
import { planMissingProviderMetadata } from './provider-metadata-fields.mjs';

const hour = 3_600_000;
const freshness = 7 * 24 * hour;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sourceFields = `id,slug,detail->>'rawg_id' AS rawg_id,detail->>'igdb_id' AS igdb_id,detail->>'steam_app_id' AS steam_app_id,detail->>'cover_image' AS cover_image`;
const schema = [
  `CREATE TABLE IF NOT EXISTS catalogue_provider_evidence (game_id TEXT NOT NULL, provider TEXT NOT NULL,
    provider_id INTEGER NOT NULL, observed_at INTEGER NOT NULL, fields TEXT NOT NULL, PRIMARY KEY(game_id,provider)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS catalogue_provider_slot (slot INTEGER PRIMARY KEY, certificate TEXT NOT NULL, evidence_sha256 TEXT NOT NULL,
    stored INTEGER NOT NULL CHECK(stored>0))`,
];

function rating(value, max) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= max;
}

function rawgMetadataEvidence(rawg, slug) {
  if (rawg.slug !== slug) return {};
  const rawDate = rawg.released;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate ?? '') ? new Date(rawDate + 'T00:00:00Z') : null;
  const release = rawg.tba !== true && date && Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === rawDate;
  const image = selectLandscapeArtwork({ rawg: { background_image: rawg.headerImage } });
  return {
    ...(typeof rawg.tba === 'boolean' && { rawg_tba: rawg.tba }),
    ...(release && { rawg_release_date: rawDate }),
    ...(image && { rawg_header_image: image }),
  };
}

export function providerRatingEvidence(cohort, evidence, now) {
  const targets = new Map(cohort.map(row => [row.id, row]));
  const rows = [];
  for (const rawg of evidence.rawg) {
    const observedAt = Date.parse(rawg.observedAt);
    const target = targets.get(rawg.id);
    assert.ok(target && Number(target.rawg_id) === rawg.rawgId && observedAt <= now && now - observedAt < hour,
      'RAWG evidence does not match a fresh, mapped game');
    const fields = {
      ...(rating(rawg.rating, 5) && Number.isSafeInteger(rawg.ratingCount) && rawg.ratingCount > 0 && { rawg_rating: rawg.rating }),
      ...(rating(rawg.metacritic, 100) && { rawg_metacritic: rawg.metacritic }),
      ...rawgMetadataEvidence(rawg, target.slug),
    };
    if (target.needs_metadata && rawg.slug === target.slug && rawg.metadata) {
      const identity = { id: target.id, slug: target.slug, rawg_id: rawg.rawgId };
      const patch = planMissingProviderMetadata(identity, identity, rawg.metadata, rawg.rawgId);
      if (patch.description) fields.rawg_description = patch.description;
      if (patch.screenshots) fields.rawg_screenshots = patch.screenshots;
    }
    if (Object.keys(fields).length) rows.push({ id: target.id, provider: 'rawg', providerId: rawg.rawgId, observedAt, fields });
  }
  for (const igdb of evidence.igdb) {
    const target = targets.get(igdb.id);
    assert.ok(target?.slug === igdb.slug && Number(target.igdb_id) === igdb.igdbId, 'IGDB evidence does not match a mapped game');
    if (!rating(igdb.igdb?.aggregatedRating, 100) || !Number.isSafeInteger(igdb.igdb.aggregatedRatingCount) ||
        igdb.igdb.aggregatedRatingCount <= 0) continue;
    const fields = { igdb_rating: Math.round(igdb.igdb.aggregatedRating) };
    if (Array.isArray(igdb.igdb?.modes)) {
      const modes = ['co-op', 'multiplayer'].filter(mode => igdb.igdb.modes.includes(mode));
      if (modes.length) fields.igdb_modes = { slug: target.slug, modes };
    }
    rows.push({ id: target.id, provider: 'igdb', providerId: igdb.igdbId, observedAt: now, fields });
  }
  for (const steam of evidence.steam ?? []) {
    assert.ok(Number(targets.get(steam.id)?.steam_app_id) === steam.appId &&
      Number.isSafeInteger(steam.observedAt) && steam.observedAt <= now && now - steam.observedAt < hour,
    'Steam review summary does not match a fresh, mapped title');
    rows.push({ id: steam.id, provider: 'steam', providerId: steam.appId, observedAt: steam.observedAt,
      fields: { ...(steam.summary && { steam_review_summary: steam.summary }),
        ...(isSteamPortraitArtwork(steam.coverImage, steam.appId) && { steam_cover_image: steam.coverImage }) } });
  }
  assert.equal(new Set(rows.map(row => `${row.id}:${row.provider}`)).size, rows.length, 'Duplicate provider evidence');
  return rows;
}

/** Provider-specific fields are derived inputs. Canonical identity, editorial
 * overrides and user-derived scores are still read from the incumbent authority. */
export function applyProviderRatings(game, rows, now) {
  const result = { ...game };
  for (const row of rows) {
    if (row.game_id !== game.id || !Number.isSafeInteger(row.observed_at) || row.observed_at > now || now - row.observed_at > freshness) continue;
    const fields = JSON.parse(row.fields);
    if (row.provider === 'rawg' && row.provider_id === Number(game.rawg_id)) {
      if (rating(fields.rawg_rating, 5)) result.rawg_rating = fields.rawg_rating;
      if (rating(fields.rawg_metacritic, 100)) result.rawg_metacritic = fields.rawg_metacritic;
    }
    if (row.provider === 'igdb' && row.provider_id === Number(game.igdb_id) && rating(fields.igdb_rating, 100)) result.igdb_rating = fields.igdb_rating;
  }
  return result;
}

function hourlyProviderShard(at) {
  const utcHour = new Date(at).getUTCHours();
  const logicalHour = utcHour >= 13 ? utcHour - 2 : Math.max(0, utcHour - 1);
  const rotation = Math.floor(at / (24 * hour)) * 22 + logicalHour;
  const group = rotation % 64;
  const first = (group * 4).toString(16).padStart(2, '0');
  const upper = group < 63 ? ((group + 1) * 4).toString(16).padStart(2, '0') : 'g';
  return { first, upper, cycle: Math.floor(rotation / 64), includeRawg: [1, 6, 13, 18].includes(utcHour) };
}

export async function refreshHostedPortrait({ db, slug, quota, hold, readFence, clock = Date.now, portrait = readQualifiedSteamPortrait }) {
  assert.match(slug, /^[a-z0-9-]{1,100}$/);
  const fence = await readFence();
  const row = await db.prepare(`SELECT ${sourceFields},detail->>'is_featured_manual' AS editorial,
      (SELECT count(*) FROM game AS mapped WHERE mapped.detail->>'steam_app_id'=game.detail->>'steam_app_id') AS owners
    FROM game WHERE slug=?`).bind(slug).first();
  const appId = Number(row?.steam_app_id);
  assert.ok(row && uuid.test(row.id) && !fence.denied.includes(row.id) && !row.editorial && row.owners === 1 &&
    !isLegacySharedSteamListing(row.slug, appId) && needsProviderPortrait(row.cover_image, appId),
  'The requested public game does not qualify for a Steam portrait repair');
  const usage = await quota();
  assert.ok(usage?.scope === 'account' && usage.plan === 'free', 'Provider regeneration quota is unavailable');
  const image = await portrait(appId);
  assert.ok(isSteamPortraitArtwork(image, appId), 'Steam did not return a verified portrait for the exact edition');
  const observedAt = clock();
  const fields = JSON.stringify({ steam_cover_image: image });
  const batchSha256 = migrationDigest({ purpose: 'repair-provider-portrait', generation: fence.generation, id: row.id, image, observedAt });
  const permit = await hold({ batchSha256, writes: 1 });
  assert.deepEqual(await readFence(), fence, 'Visibility changed before portrait evidence persistence');
  assert.ok(permit?.batchSha256 === batchSha256 && permit.rows === 1 && clock() < permit.deadline, 'Portrait write permit is unavailable');
  const result = await db.prepare(`INSERT INTO catalogue_provider_evidence (game_id,provider,provider_id,observed_at,fields)
    SELECT id,'steam',?,?,? FROM game WHERE id=? AND slug=? AND detail->>'steam_app_id'=?
      AND detail->>'cover_image' IS ? AND coalesce(detail->>'is_featured_manual',0)=0
    ON CONFLICT(game_id,provider) DO UPDATE SET observed_at=excluded.observed_at,fields=excluded.fields
    WHERE catalogue_provider_evidence.provider_id=excluded.provider_id AND excluded.observed_at>catalogue_provider_evidence.observed_at
      AND (catalogue_provider_evidence.fields->>'steam_review_summary' IS NULL OR EXISTS(
        SELECT 1 FROM game WHERE id=excluded.game_id AND
          coalesce(detail->'steam_review_summary'->>'observedAt',0)>=catalogue_provider_evidence.observed_at))`)
    .bind(appId, observedAt, fields, row.id, slug, appId, row.cover_image).all();
  const saved = await db.prepare("SELECT fields,observed_at FROM catalogue_provider_evidence WHERE game_id=? AND provider='steam' AND provider_id=?")
    .bind(row.id, appId).first();
  assert.ok(result.meta.rows_written <= 1 && saved?.fields === fields && saved.observed_at === observedAt,
    'Verified portrait evidence did not persist');
  return observedAt;
}

export async function refreshHostedProviders({ db, quota, hold, readFence, env, apply, clock = Date.now, collect = collectRegenerationEvidence, ratingCoverage = false }) {
  const start = clock();
  const slot = Math.floor(start / ((ratingCoverage ? 1 : 6) * hour));
  const fence = await readFence();
  const tables = await db.prepare("SELECT name FROM sqlite_master WHERE name IN ('catalogue_provider_evidence','catalogue_provider_slot')").bind().all();
  const provisioned = tables.results.length === 2;
  const readSlot = () => db.prepare('SELECT certificate,evidence_sha256,stored FROM catalogue_provider_slot WHERE slot=?').bind(slot).first();
  if (apply && provisioned && await readSlot()) return { outcome: 'provider-generation-current' };
  const usage = await quota();
  assert.ok(usage?.scope === 'account' && usage.plan === 'free', 'Provider regeneration quota is unavailable');
  const pivot = `${((slot * 0x09e3779b) >>> 0).toString(16).padStart(8, '0')}-0000-0000-0000-000000000000`;
  const deny = new Set(fence.denied);
  const shard = ratingCoverage ? hourlyProviderShard(start) : null;
  let inventory;
  if (shard) {
    inventory = (await db.prepare(`SELECT ${sourceFields} FROM game WHERE id>=? AND id<? ORDER BY id LIMIT 241`)
      .bind(shard.first, shard.upper).all()).results;
    assert.ok(inventory.length <= 240, 'The hourly provider inventory exceeds its read bound');
  } else {
    const [left, right] = await db.batch([
      db.prepare(`SELECT ${sourceFields} FROM game WHERE id>=? ORDER BY id LIMIT 64`).bind(pivot),
      db.prepare(`SELECT ${sourceFields} FROM game WHERE id<? ORDER BY id LIMIT 64`).bind(pivot),
    ]);
    inventory = [...left.results, ...right.results];
  }
  if (provisioned && env.CATALOGUE_HOSTED_METADATA_UPDATES === 'true' && (shard?.includeRawg ?? true)) {
    const missing = (await db.prepare(`
      SELECT ${sourceFields},1 AS needs_metadata,
        coalesce(json_array_length(detail->'screenshots'),0)=0 AS needs_screenshots
      FROM game
      WHERE detail->>'rawg_id' IS NOT NULL
        AND (coalesce(detail->>'header_image','')='' OR coalesce(detail->>'description','')=''
          OR coalesce(json_array_length(detail->'screenshots'),0)=0)
        AND NOT EXISTS(SELECT 1 FROM catalogue_provider_evidence e
          WHERE e.game_id=game.id AND e.provider='rawg' AND e.observed_at>?)
      ORDER BY coalesce(unixepoch(detail->>'created_at'),0)>=? DESC,id>=? DESC,id LIMIT 4`)
      .bind(start - 24 * hour, Math.floor((start - 24 * hour) / 1000), pivot).all()).results;
    const reserved = new Set(missing.map(row => row.id));
    // Metadata candidates receive their small RAWG budget without expanding the IGDB shard.
    inventory = [...missing.map(row => ({ ...row, igdb_id: null })),
      ...inventory.filter(row => !reserved.has(row.id))];
  }
  if (provisioned && env.CATALOGUE_HOSTED_METADATA_UPDATES === 'true' && env.CATALOGUE_HOSTED_STEAM_AGGREGATES === 'true' && slot % 2 === 0) {
    const portrait = (await db.prepare(`SELECT ${sourceFields},1 AS needs_portrait FROM game
      WHERE detail->>'steam_app_id' IS NOT NULL AND coalesce(detail->>'is_featured_manual',0)=0
        AND (coalesce(detail->>'cover_image','')='' OR detail->>'cover_image' LIKE '%/header.jpg%'
          OR detail->>'cover_image' LIKE 'https://media.rawg.io/%')
        AND NOT EXISTS(SELECT 1 FROM catalogue_provider_evidence e WHERE e.game_id=game.id AND e.provider='steam' AND e.observed_at>?)
      ORDER BY coalesce(unixepoch(detail->>'created_at'),0)>=? DESC,id>=? DESC,id LIMIT 2`)
      .bind(start - 24 * hour, Math.floor((start - 7 * 24 * hour) / 1000), pivot).all()).results
      .find(row => !deny.has(row.id));
    if (portrait) {
      const existing = inventory.find(row => row.id === portrait.id);
      inventory = [{ ...portrait, ...existing, needs_portrait: 1,
        ...(existing ? {} : { rawg_id: null, igdb_id: null }) }, ...inventory.filter(row => row.id !== portrait.id)];
    }
  }
  const cohort = inventory.filter(row => !deny.has(row.id) && uuid.test(row.id));
  const evidence = await collect(cohort, { env, ratingCoverage, includeRawg: shard?.includeRawg ?? true,
    steamRotation: shard?.cycle ?? slot });
  const rows = providerRatingEvidence(cohort, evidence, clock());
  assert.deepEqual(await readFence(), fence, 'Visibility changed during provider regeneration');
  if (!rows.length) return { outcome: 'provider-rating-evidence-unavailable', rawgMatches: evidence.rawg.length, igdbMatches: evidence.igdb.length };
  assert.ok(rows.length <= (ratingCoverage ? 165 : 11), 'Provider regeneration exceeded the bounded cohort');
  const digest = migrationDigest({ slot, fence, rows });
  const result = { outcome: apply ? 'provider-generation-persisted' : 'provider-generation-verified',
    digest, rawg: rows.filter(x => x.provider === 'rawg').length, igdb: rows.filter(x => x.provider === 'igdb').length,
    ...(env?.CATALOGUE_HOSTED_STEAM_AGGREGATES === 'true' && { steam: rows.filter(x => x.provider === 'steam').length }),
    ...(shard && { shard: shard.first, igdbCandidates: evidence.igdbCandidates }) };
  if (!apply) return result;
  const reserve = async (key, writes) => {
    const batchSha256 = migrationDigest({ provider: slot, key });
    const grant = await hold({ batchSha256, writes });
    assert.ok(grant?.batchSha256 === batchSha256 && grant.rows === writes && clock() < grant.deadline, 'Provider write permit is unavailable');
  };
  if (!provisioned) {
    const budget = 8;
    await reserve('schema', budget);
    const created = await db.batch(schema.map(sql => db.prepare(sql).bind()));
    assert.ok(created.reduce((sum, item) => sum + item.meta.rows_written, 0) <= budget, 'Provider schema exceeded its metered budget');
  }
  await reserve('ratings', rows.length + 1);
  assert.deepEqual(await readFence(), fence, 'Visibility changed before provider evidence persistence');
  const payload = JSON.stringify(rows.map(({ id, provider, providerId, observedAt, fields }) =>
    [id, provider, providerId, observedAt, JSON.stringify(fields)]));
  const exactSql = `SELECT count(*) FROM json_each(?) AS j JOIN catalogue_provider_evidence AS e
    ON e.game_id=j.value->>0 AND e.provider=j.value->>1 AND e.provider_id=j.value->>2
    AND e.observed_at=j.value->>3 AND e.fields=j.value->>4
    JOIN game AS g ON g.id=e.game_id AND CAST(g.detail->>(CASE WHEN e.provider='steam'
      THEN 'steam_app_id' ELSE e.provider || '_id' END) AS INTEGER)=e.provider_id`;
  let metered;
  try {
    const wrote = await db.batch([
    db.prepare(`INSERT INTO catalogue_provider_evidence
      (game_id,provider,provider_id,observed_at,fields)
      SELECT g.id,j.value->>1,j.value->>2,j.value->>3,j.value->>4 FROM json_each(?) AS j
      JOIN game AS g ON g.id=j.value->>0
      WHERE CAST(g.detail->>(CASE WHEN j.value->>1='steam' THEN 'steam_app_id'
        ELSE (j.value->>1) || '_id' END) AS INTEGER)=j.value->>2
      ON CONFLICT(game_id,provider) DO UPDATE SET provider_id=excluded.provider_id,observed_at=excluded.observed_at,fields=excluded.fields
      WHERE excluded.observed_at>catalogue_provider_evidence.observed_at`).bind(payload),
      db.prepare(`INSERT INTO catalogue_provider_slot(slot,certificate,evidence_sha256,stored)
        VALUES (?,?,?,CASE WHEN (${exactSql})=? THEN ? ELSE NULL END) RETURNING slot`)
        .bind(slot, fence.generation, digest, payload, rows.length, rows.length),
    ]);
    metered = wrote.reduce((sum, item) => sum + item.meta.rows_written, 0);
  } catch {
    // On an ambiguous response, accept solely the matching durable receipt and evidence.
  }
  const [saved, verified] = await Promise.all([readSlot(), db.prepare(`SELECT (${exactSql}) AS exact`).bind(payload).first()]);
  assert.ok(saved?.evidence_sha256 === digest && saved.stored === rows.length && verified?.exact === rows.length &&
    (metered === undefined || metered <= rows.length + 1), 'The exact provider generation did not persist within its budget');
  return { ...result, rowsWritten: metered ?? null };
}
