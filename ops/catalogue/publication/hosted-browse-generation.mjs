import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isSteamPortraitArtwork } from '../../../src/lib/utils/artwork-policy.mjs';
import { migrationDigest } from './reconcile-current-data.mjs';
import { applyProviderRatings } from './hosted-provider-regeneration.mjs';

const hour = 3_600_000;
const bucketMs = 6 * hour;
const leaseMs = 24 * hour;
const pageSize = 25;
const sourcePageSize = 128;
const sourceMax = 10_000;
const uid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9-]{1,100}$/;
const sha = /^[a-f0-9]{64}$/;
const qualifiedSorts = ['newest', 'top-rated'];
const providerClockSkew = 5000;
const schema = [
  `CREATE TABLE IF NOT EXISTS browse_release (slot INTEGER PRIMARY KEY CHECK(slot=1), generation TEXT NOT NULL,
    certificate TEXT NOT NULL, observed_at INTEGER NOT NULL, expires_at INTEGER NOT NULL CHECK(expires_at>observed_at), modes TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS browse_release_page (generation TEXT NOT NULL, mode TEXT NOT NULL, page INTEGER NOT NULL,
    body TEXT NOT NULL, PRIMARY KEY(generation,mode,page)) WITHOUT ROWID`,
];

// Node's TypeScript stripping is enough for the existing ranking functions. Resolve
// the same src aliases and extensionless imports as the application for this import.
async function loadBrowseRanker() {
  const src = fileURLToPath(new URL('../../../src', import.meta.url));
  const rootUrl = pathToFileURL(src + sep).href;
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (!context.parentURL?.startsWith(rootUrl) || !/^(?:@\/|\.)/.test(specifier)) return next(specifier, context);
    const path = specifier.startsWith('@/') ? resolve(src, specifier.slice(2))
      : fileURLToPath(new URL(specifier, context.parentURL));
    if (!path.startsWith(src + sep)) return next(specifier, context);
    for (const tail of ['', '.ts', '.mjs', '.js', `${sep}index.ts`]) {
      if (/\.(?:ts|mjs|js)$/.test(path + tail) && existsSync(path + tail)) return next(pathToFileURL(path + tail).href, context);
    }
    return next(specifier, context);
  } });
  try { return (await import('../../../src/lib/services/browse-generation.ts')).generateBrowseOrder; }
  finally { hooks.deregister(); }
}

async function readCatalogue(db, denied, deadline, clock, useProviderRatings, stage) {
  const count = () => db.prepare('SELECT count(*) AS total FROM game').bind().first();
  const size = (await count())?.total;
  assert.ok(Number.isSafeInteger(size) && size > 0 && size <= sourceMax, 'Browse source inventory is outside the approved cohort');
  const excluded = new Set(denied);
  const games = [];
  const publishedFields = new Map();
  let last = '';
  let seen = 0;
  while (seen < size) {
    assert.ok(clock() < deadline, 'Browse generation source read expired');
    stage('catalogue detail page ' + (1 + Math.floor(seen / sourcePageSize)));
    const { results } = await db.prepare('SELECT id,slug,detail FROM game WHERE id>? ORDER BY id LIMIT ?', sourcePageSize + 4).bind(last, sourcePageSize).all();
    assert.ok(results.length && results.length <= Math.min(sourcePageSize, size - seen), 'Browse source inventory changed');
    const ratingsById = new Map();
    if (useProviderRatings) {
      stage('provider evidence page ' + (1 + Math.floor(seen / sourcePageSize)));
      const sample = await db.prepare(`SELECT game_id,provider,provider_id,observed_at,fields FROM catalogue_provider_evidence
        WHERE game_id>=? AND game_id<=? ORDER BY game_id,provider LIMIT ?`, results.length * 2 + 8).bind(results[0].id, results.at(-1).id, results.length * 2 + 1).all();
      assert.ok(sample.results.length <= results.length * 2, 'Provider evidence is outside its scoped cohort');
      for (const row of sample.results) {
        if (!ratingsById.has(row.game_id)) ratingsById.set(row.game_id, []);
        ratingsById.get(row.game_id).push(row);
      }
    }
    seen += results.length;
    for (const row of results) {
      assert.ok(uid.test(row.id) && row.id > last && slug.test(row.slug) && Buffer.byteLength(row.detail) <= 64 * 1024,
        'Invalid game in the certified Browse inventory');
      last = row.id;
      if (excluded.has(row.id)) continue;
      const detail = JSON.parse(row.detail);
      assert.ok(detail.id === row.id && detail.slug === row.slug, 'Browse identity differs from the certified catalogue');
      const published = detail.published_igdb;
      const cover = detail.published_metadata?.cover_image;
      const fields = {};
      if (published?.id === detail.igdb_id && published?.rating === detail.igdb_rating &&
          published?.rating === detail.critic_score && detail.rawg_metacritic == null &&
          Number.isSafeInteger(published?.observedAt) && published.observedAt > 0 && published.observedAt <= clock()) {
        fields.publishedIgdb = { id: published.id, rating: published.rating, observedAt: published.observedAt };
      }
      if (Number.isSafeInteger(cover?.id) && cover.id > 0 && cover.id === detail.steam_app_id &&
          cover.value === detail.cover_image && isSteamPortraitArtwork(cover.value, cover.id) &&
          Number.isSafeInteger(cover.observedAt) && cover.observedAt > 0 && cover.observedAt <= clock()) {
        fields.publishedCover = { id: cover.id, observedAt: cover.observedAt, value: cover.value };
      }
      if (fields.publishedIgdb || fields.publishedCover) publishedFields.set(row.id, fields);
      const ratings = ratingsById.get(row.id);
      games.push(ratings ? applyProviderRatings(detail, ratings, clock()) : detail);
    }
  }
  assert.equal((await count())?.total, size, 'Browse source inventory changed during construction');
  return { games, publishedFields };
}

function planPages(modes, publishedFields) {
  const pages = [];
  const metadata = {};
  for (const { sort, identities, exact, qualified } of modes) {
    const total = identities.length;
    metadata[sort] = { total, exact, ...(qualified && { qualified }) };
    for (let offset = 0; offset < total; offset += pageSize) {
      const page = offset / pageSize + 1;
      const items = identities.slice(offset, offset + pageSize).map(identity => ({
        ...identity, ...publishedFields.get(identity.id),
      }));
      const data = { items, total, page, pageSize, totalIsExact: exact,
        hasMore: offset + pageSize < total,
        ...(!exact && { notice: 'Results are from a bounded catalogue selection. Use filters to narrow the search.' }) };
      pages.push({ mode: sort, page, body: JSON.stringify({ success: true, data }) });
    }
  }
  return { metadata, pages };
}

export function createBrowseOrderReader(key, send = fetch) {
  assert.ok(sha.test(key ?? ''), 'The protected Browse source credential is unavailable');
  return async (sort) => {
    assert.ok(qualifiedSorts.includes(sort), 'Unsupported Browse source cohort');
    const response = await send(`https://www.verdict.games/api/internal/catalogue-browse-order?sort=${sort}`, {
      method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(9_500),
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Object.assign(new Error('Hosted Browse source did not verify'), { status: response.status });
    }
    assert.ok(response.ok && response.headers.get('Cache-Control')?.includes('no-store') &&
      response.headers.get('Content-Type')?.startsWith('application/json'), 'Hosted Browse source did not verify');
    const text = await response.text();
    assert.ok(Buffer.byteLength(text) <= 24_000, 'Hosted Browse source response is too large');
    const body = JSON.parse(text);
    assert.equal(body?.success, true, 'Hosted Browse source rejected the request');
    return body.data;
  };
}

async function readQualifiedModes(games, readOrder, clock) {
  const byId = new Map(games.map(({ id, slug }) => [id, { id, slug }]));
  const modes = [];
  const deferred = {};
  for (const sort of qualifiedSorts) {
    let data;
    try {
      data = await readOrder(sort);
    } catch (error) {
      deferred[sort] = Number.isInteger(error?.status) ? `source-http-${error.status}` : 'source-unavailable';
      continue;
    }
    const now = clock();
    if (!(data?.sort === sort && Array.isArray(data.ids) && data.ids.length <= 500 &&
        new Set(data.ids).size === data.ids.length && typeof data.totalIsExact === 'boolean' &&
        Number.isSafeInteger(data.observedAt) && data.observedAt <= now + providerClockSkew && now - data.observedAt <= 15 * 60_000)) {
      deferred[sort] = 'source-stale-or-invalid';
      continue;
    }
    const identities = data.ids.map(id => byId.get(id));
    if (identities.some(row => !row)) {
      deferred[sort] = 'identity-outside-certificate';
      continue;
    }
    modes.push({ sort, exact: data.totalIsExact, identities, qualified: true });
  }
  return { modes, deferred };
}

async function metered(db, hold, digest, statements, clock, writes = statements.length) {
  const permit = await hold({ batchSha256: digest, writes });
  assert.ok(permit?.batchSha256 === digest && permit.rows === writes && clock() < permit.deadline,
    'Browse generation write hold unavailable');
  const result = await db.batch(statements);
  assert.ok(result.length === statements.length && result.reduce((sum, row) => sum + row.meta.rows_written, 0) <= writes,
    'Browse generation exceeded its metered batch');
  return result;
}

export async function publishHostedBrowse({ db, readFence, quota, hold, apply, clock = Date.now, rank, providerRatings = false, readOrder, stage = () => {} }) {
  const start = clock();
  const observed = Math.floor(start / bucketMs) * bucketMs;
  const deadline = start + 180_000;
  const fence = await readFence();
  assert.ok(sha.test(fence.generation) && Number.isSafeInteger(fence.epoch) && Array.isArray(fence.denied), 'Browse visibility evidence is incomplete');
  const usage = await quota();
  assert.ok(usage?.plan === 'free' && usage.scope === 'account', 'Browse account quota unavailable');
  const available = await db.prepare("SELECT name FROM sqlite_master WHERE name IN ('browse_release','browse_release_page')").bind().all();
  const provisioned = available.results.length === 2;
  const pointer = () => db.prepare('SELECT generation,certificate,observed_at,expires_at,modes FROM browse_release WHERE slot=1', 1).bind().first();
  const current = provisioned ? await pointer() : null;
  const currentModes = current && JSON.parse(current.modes);
  assert.ok(!current || current.observed_at <= observed, 'Future Browse release');
  const currentBucket = current?.certificate === fence.generation && current.observed_at === observed && current.expires_at > start;
  const staged = generation => db.prepare('SELECT mode,page,body FROM browse_release_page WHERE generation=? ORDER BY mode,page LIMIT 141', 145)
    .bind(generation).all();

  // A prior job may have committed the pointer and lost its response. Reuse
  // only after verifying the exact original digest between fresh fence and
  // pointer reads. A failed read or ambiguous write ends the current attempt.
  async function confirmCurrent() {
    stage('committed page verification');
    const { generation, expires_at: expiresAt } = current;
    assert.ok(sha.test(generation) && expiresAt === observed + leaseMs &&
      currentModes.relevance?.total && currentModes['recently-added']?.total, 'Invalid committed Browse release');
    const order = Object.keys(currentModes);
    const pages = (await staged(generation)).results;
    assert.ok(pages.length > 0 && pages.length <= 140);
    pages.sort((a,b) => order.indexOf(a.mode) - order.indexOf(b.mode) || a.page - b.page);
    assert.equal(migrationDigest({ fence, observed, expiresAt, metadata: currentModes, pages }),
      generation, 'Committed Browse pages differ from the release');
    assert.deepEqual(await pointer(), current, 'Browse pointer changed during verification');
    assert.deepEqual(await readFence(), fence, 'Browse visibility moved during verification');
    assert.ok(clock() < deadline && clock() < expiresAt, 'Browse verification expired');
  }
  if (apply && currentBucket && (!readOrder || qualifiedSorts.every(sort => currentModes[sort]?.qualified === true))) {
    await confirmCurrent();
    return { outcome: 'browse-generation-current', generation: current.generation, expiresAt: current.expires_at };
  }

  const useProviderRatings = providerRatings && await db.prepare("SELECT 1 AS available FROM sqlite_master WHERE name='catalogue_provider_evidence'").bind().first();
  const { games, publishedFields } = await readCatalogue(db, fence.denied, deadline, clock, useProviderRatings, stage);
  stage('rank and qualify orders');
  const build = rank ?? await loadBrowseRanker();
  const modes = build(games, observed);
  const { modes: qualified, deferred } = readOrder ? await readQualifiedModes(games, readOrder, clock) : { modes: [], deferred: {} };
  const extraDeferred = Object.keys(deferred).length > 0;
  assert.ok(apply || !extraDeferred, `Hosted Browse source was stale or inconsistent: ${JSON.stringify(deferred)}`);
  if (apply && currentBucket && (qualified.every(({ sort }) => currentModes[sort]?.qualified === true) ||
      Object.keys(deferred).some(sort => currentModes[sort]?.qualified === true))) {
    await confirmCurrent();
    return { outcome: 'browse-extra-deferred', generation: current.generation, expiresAt: current.expires_at, extraDeferred: deferred };
  }
  const { metadata, pages } = planPages(
    [...modes.filter(mode => !qualified.some(({ sort }) => sort === mode.sort)), ...qualified], publishedFields);
  assert.ok(metadata.relevance?.total && metadata['recently-added']?.total && pages.length <= 140,
    'Browse generation lacks a required cohort or exceeds its page budget');
  const expiresAt = observed + leaseMs;
  const generation = migrationDigest({ fence, observed, expiresAt, metadata, pages });
  const proof = { generation, sourceGames: games.length, modes: metadata, pages: pages.length, expiresAt,
    ...(extraDeferred && { extraDeferred: deferred }) };
  assert.deepEqual(await readFence(), fence, 'Browse visibility moved during source generation');
  if (!apply) return { outcome: 'browse-generation-verified', ...proof };

  const execute = (key, statements, writes) => metered(db, hold, migrationDigest({ browse: generation, key }), statements, clock, writes);
  // D1 meters schema rows separately from the resulting table's data rows.
  if (!provisioned) await execute('schema', schema.map(sql => db.prepare(sql).bind()), 8);
  stage('read staged pages');
  // A prior batch may have committed before its response was lost. Validate
  // every surviving byte before reserving or writing any more of this cohort.
  const pageKey = row => JSON.stringify([row.mode, row.page]);
  const pending = new Map(pages.map(row => [pageKey(row), row.body]));
  assert.equal(pending.size, pages.length, 'Duplicate planned Browse page');
  for (const row of (await staged(generation)).results) {
    const key = pageKey(row);
    assert.ok(pending.has(key) && pending.get(key) === row.body, 'Conflicting staged Browse page');
    pending.delete(key);
  }
  const missing = pages.filter(row => pending.has(pageKey(row)));
  for (let offset = 0; offset < missing.length; offset += 8) {
    assert.ok(clock() < deadline, 'Browse generation staging deadline expired');
    stage('write page batch ' + (1 + offset / 8));
    const batch = missing.slice(offset, offset + 8);
    await execute(batch.map(row => [row.mode, row.page]), batch.map(({ mode, page, body }) => db.prepare(`INSERT INTO browse_release_page
      (generation,mode,page,body) VALUES (?,?,?,?) ON CONFLICT DO NOTHING`).bind(generation, mode, page, body)));
  }
  stage('verify staged pages');
  const compare = (a, b) => a.mode.localeCompare(b.mode) || a.page - b.page;
  assert.deepEqual((await staged(generation)).results.sort(compare), [...pages].sort(compare), 'Staged Browse generation differs from the verified pages');
  assert.deepEqual(await readFence(), fence, 'Browse visibility moved before activation');
  assert.ok(clock() < deadline && clock() < expiresAt, 'Browse generation activation expired');
  stage('activate release pointer');
  const [activated] = await execute('activate', [db.prepare(`INSERT INTO browse_release(slot,generation,certificate,observed_at,expires_at,modes)
    SELECT 1,?,?,?,?,? WHERE (SELECT generation FROM browse_release WHERE slot=1) IS ?
    ON CONFLICT(slot) DO UPDATE SET generation=excluded.generation,certificate=excluded.certificate,
      observed_at=excluded.observed_at,expires_at=excluded.expires_at,modes=excluded.modes
    RETURNING generation`).bind(generation, fence.generation, observed, expiresAt, JSON.stringify(metadata), current?.generation ?? null)]);
  assert.equal(activated.results[0]?.generation, generation, 'The active Browse generation changed concurrently');
  stage('verify active visibility');
  assert.deepEqual(await readFence(), fence, 'Browse visibility moved after activation');
  // Keep the active cohort and its previous rollback cohort. These pages are
  // derived artifacts, and the bounded cleanup uses the same account budget.
  const retentionLimit = 140;
  const predecessor = current?.generation ?? generation;
  let pruningDeferred = false;
  try {
    const oldPages = await db.prepare(`SELECT count(*) AS total FROM (SELECT 1 FROM browse_release_page
      WHERE generation NOT IN (?,?) LIMIT ?)`).bind(generation, predecessor, retentionLimit).first();
    if (oldPages?.total > 0) {
      await execute('retention', [db.prepare(`DELETE FROM browse_release_page
        WHERE (generation,mode,page) IN (SELECT generation,mode,page FROM browse_release_page
          WHERE generation NOT IN (?,?) ORDER BY generation,mode,page LIMIT ?)
          AND (SELECT generation FROM browse_release WHERE slot=1)=?`).bind(generation, predecessor, oldPages.total, generation)], oldPages.total);
    }
  } catch {
    pruningDeferred = true;
  }
  return { outcome: 'browse-generation-published', ...proof, ...(pruningDeferred && { pruningDeferred }) };
}
