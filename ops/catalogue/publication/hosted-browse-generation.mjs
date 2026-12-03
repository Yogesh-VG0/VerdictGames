import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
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

async function readCatalogue(db, denied, deadline, clock, useProviderRatings) {
  const count = () => db.prepare('SELECT count(*) AS total FROM game').bind().first();
  const size = (await count())?.total;
  assert.ok(Number.isSafeInteger(size) && size > 0 && size <= sourceMax, 'Browse source inventory is outside the approved cohort');
  const excluded = new Set(denied);
  const games = [];
  let last = '';
  let seen = 0;
  while (seen < size) {
    assert.ok(clock() < deadline, 'Browse generation source read expired');
    const { results } = await db.prepare('SELECT id,slug,detail FROM game WHERE id>? ORDER BY id LIMIT ?').bind(last, sourcePageSize).all();
    assert.ok(results.length && results.length <= Math.min(sourcePageSize, size - seen), 'Browse source inventory changed');
    const ratingsById = new Map();
    if (useProviderRatings) {
      const sample = await db.prepare(`SELECT game_id,provider,provider_id,observed_at,fields FROM catalogue_provider_evidence
        WHERE game_id>=? AND game_id<=? ORDER BY game_id,provider`).bind(results[0].id, results.at(-1).id).all();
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
      const ratings = ratingsById.get(row.id);
      games.push(ratings ? applyProviderRatings(detail, ratings, clock()) : detail);
    }
  }
  assert.equal((await count())?.total, size, 'Browse source inventory changed during construction');
  return games;
}

function planPages(modes) {
  const pages = [];
  const metadata = {};
  for (const { sort, identities, exact } of modes) {
    const total = identities.length;
    metadata[sort] = { total, exact };
    for (let offset = 0; offset < total; offset += pageSize) {
      const page = offset / pageSize + 1;
      const data = { items: identities.slice(offset, offset + pageSize), total, page, pageSize, totalIsExact: exact,
        hasMore: offset + pageSize < total,
        ...(!exact && { notice: 'Results are from a bounded catalogue selection. Use filters to narrow the search.' }) };
      pages.push({ mode: sort, page, body: JSON.stringify({ success: true, data }) });
    }
  }
  return { metadata, pages };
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

export async function publishHostedBrowse({ db, readFence, quota, hold, apply, clock = Date.now, rank, providerRatings = false }) {
  const start = clock();
  const observed = Math.floor(start / bucketMs) * bucketMs;
  const deadline = start + 180_000;
  const fence = await readFence();
  assert.ok(sha.test(fence.generation) && Number.isSafeInteger(fence.epoch) && Array.isArray(fence.denied), 'Browse visibility evidence is incomplete');
  const usage = await quota();
  assert.ok(usage?.plan === 'free' && usage.scope === 'account', 'Browse account quota unavailable');
  const available = await db.prepare("SELECT name FROM sqlite_master WHERE name IN ('browse_release','browse_release_page')").bind().all();
  const provisioned = available.results.length === 2;
  const current = provisioned ? await db.prepare('SELECT generation,certificate,observed_at,expires_at FROM browse_release WHERE slot=1').bind().first() : null;
  if (apply && current?.certificate === fence.generation && current.observed_at >= observed && current.expires_at > start) {
    return { outcome: 'browse-generation-current', generation: current.generation, expiresAt: current.expires_at };
  }

  const useProviderRatings = providerRatings && await db.prepare("SELECT 1 AS available FROM sqlite_master WHERE name='catalogue_provider_evidence'").bind().first();
  const games = await readCatalogue(db, fence.denied, deadline, clock, useProviderRatings);
  const build = rank ?? await loadBrowseRanker();
  const { metadata, pages } = planPages(build(games, observed));
  assert.ok(metadata.relevance?.total && metadata['recently-added']?.total && pages.length <= 140,
    'Browse generation lacks a required cohort or exceeds its page budget');
  const expiresAt = observed + leaseMs;
  const generation = migrationDigest({ fence, observed, expiresAt, metadata, pages });
  const proof = { generation, sourceGames: games.length, modes: metadata, pages: pages.length, expiresAt };
  assert.deepEqual(await readFence(), fence, 'Browse visibility moved during source generation');
  if (!apply) return { outcome: 'browse-generation-verified', ...proof };

  const execute = (key, statements, writes) => metered(db, hold, migrationDigest({ browse: generation, key }), statements, clock, writes);
  // D1 meters schema rows separately from the resulting table's data rows.
  if (!provisioned) await execute('schema', schema.map(sql => db.prepare(sql).bind()), 8);
  const staged = () => db.prepare('SELECT mode,page,body FROM browse_release_page WHERE generation=? ORDER BY mode,page').bind(generation).all();
  const indexed = new Map((await staged()).results.map(row => [`${row.mode}:${row.page}`, row.body]));
  const missing = pages.filter(row => !indexed.has(`${row.mode}:${row.page}`));
  for (let offset = 0; offset < missing.length; offset += 8) {
    assert.ok(clock() < deadline, 'Browse generation staging deadline expired');
    const batch = missing.slice(offset, offset + 8);
    await execute(batch.map(row => [row.mode, row.page]), batch.map(({ mode, page, body }) => db.prepare(`INSERT INTO browse_release_page
      (generation,mode,page,body) VALUES (?,?,?,?) ON CONFLICT DO NOTHING`).bind(generation, mode, page, body)));
  }
  const compare = (a, b) => a.mode.localeCompare(b.mode) || a.page - b.page;
  assert.deepEqual((await staged()).results.sort(compare), [...pages].sort(compare), 'Staged Browse generation differs from the verified pages');
  assert.deepEqual(await readFence(), fence, 'Browse visibility moved before activation');
  assert.ok(clock() < deadline && clock() < expiresAt, 'Browse generation activation expired');
  const [activated] = await execute('activate', [db.prepare(`INSERT INTO browse_release(slot,generation,certificate,observed_at,expires_at,modes)
    SELECT 1,?,?,?,?,? WHERE (SELECT generation FROM browse_release WHERE slot=1) IS ?
    ON CONFLICT(slot) DO UPDATE SET generation=excluded.generation,certificate=excluded.certificate,
      observed_at=excluded.observed_at,expires_at=excluded.expires_at,modes=excluded.modes
    RETURNING generation`).bind(generation, fence.generation, observed, expiresAt, JSON.stringify(metadata), current?.generation ?? null)]);
  assert.equal(activated.results[0]?.generation, generation, 'The active Browse generation changed concurrently');
  assert.deepEqual(await readFence(), fence, 'Browse visibility moved after activation');
  return { outcome: 'browse-generation-published', ...proof };
}
