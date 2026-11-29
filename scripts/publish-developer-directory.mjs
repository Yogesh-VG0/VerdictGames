import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { buildDeveloperDirectory, developerDirectoryKey, isDeveloperDirectory } from '../src/lib/services/developer-directory-snapshot.mjs';
import { slugify } from '../src/lib/utils/slug-format.mjs';
import { reviewedHostIsReady } from './check-maintenance-pressure.mjs';
import { checkLivePaging } from './lib/supabase-host-metrics.mjs';
import { closeDb, connectDb, getDbUrl } from './lib/db-connect.mjs';

/** The source package comes from one independently reviewed, fenced public export. */
export function prepareDeveloperDirectory(bundle, now = Date.now()) {
  const { before, capturedAt, games, orderedNames, expectedSlugs } = bundle;
  assert.match(before ?? '', /^[1-9]\d{0,19}$/);
  assert.ok(Array.isArray(games) && games.length > 0 && games.length <= 20_000 &&
    Array.isArray(orderedNames) && orderedNames.length <= games.length &&
    Array.isArray(expectedSlugs) && expectedSlugs.length <= games.length, 'Invalid developer inventory');
  const unsorted = buildDeveloperDirectory(games, capturedAt, slugify);
  assert.ok(isDeveloperDirectory(unsorted, slugify, now), 'Developer inventory is invalid or expired');
  const usedNames = new Set(Object.values(unsorted.groups).flat());
  assert.ok(orderedNames.length === usedNames.size && new Set(orderedNames).size === usedNames.size &&
    orderedNames.every(name => usedNames.has(name)), 'Authoritative developer alias order is incomplete');
  assert.deepEqual(Object.keys(unsorted.groups).sort(), [...expectedSlugs].sort(), 'Developer routes differ from the reviewed inventory');
  const positions = new Map(orderedNames.map((name, index) => [name, index]));
  const groups = Object.fromEntries(Object.entries(unsorted.groups)
    .map(([slug, names]) => [slug, names.sort((a, b) => positions.get(a) - positions.get(b))]));
  return { ...unsorted, groups, sourceBefore: before };
}

async function publishDirectory(sql, snapshot) {
  assert.ok(isDeveloperDirectory(snapshot, slugify), 'Developer snapshot expired before publication');
  return sql.begin('isolation level repeatable read', async tx => {
    await tx`SET LOCAL statement_timeout = '1500ms'`;
    await tx`SET LOCAL lock_timeout = '250ms'`;
    const [{ fenced }] = await tx`SELECT catalogue_dirty.projection_fenced(${snapshot.sourceBefore}::xid8) AS fenced`;
    assert.equal(fenced, true, 'Current source changed after developer capture');
    const capturedAt = new Date(snapshot.generatedAt).toISOString();
    const rows = await tx`
      INSERT INTO public.gx_cache (feed_key, payload, fetched_at, updated_at)
      VALUES (${developerDirectoryKey}, ${tx.json(snapshot)}, ${capturedAt}::timestamptz, now())
      ON CONFLICT (feed_key) DO UPDATE SET payload=excluded.payload, fetched_at=excluded.fetched_at, updated_at=now()
      WHERE gx_cache.fetched_at IS NULL OR gx_cache.fetched_at < excluded.fetched_at
      RETURNING feed_key`;
    return rows.length === 1;
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [input, expected, output, operation] = process.argv.slice(2);
  assert.ok(input && output && (!operation || operation === '--publish'), 'Supply an exact source package, digest and new output');
  const bytes = readFileSync(input);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), expected, 'Unverified developer source package');
  const snapshot = prepareDeveloperDirectory(JSON.parse(bytes));
  writeFileSync(output, JSON.stringify(snapshot) + '\n', { flag: 'wx' });
  if (!operation) {
    console.log(JSON.stringify({ developers: snapshot.count, published: false }));
  } else {
    assert.ok(reviewedHostIsReady(process.env.CATALOGUE_HOST_PRESSURE_RECEIPT) &&
      await checkLivePaging(process.env.SUPABASE_METRICS_API_KEY), 'Current host readiness is required');
    const project = 'vjzsvnaswronkctazarn';
    const { hostname, username } = new URL(getDbUrl());
    assert.ok(hostname === `db.${project}.supabase.co` ||
      (hostname.endsWith('.pooler.supabase.com') && username.endsWith(`.${project}`)), 'Unexpected publication target');
    const sql = connectDb('developer-directory');
    try {
      const written = await publishDirectory(sql, snapshot);
      console.log(JSON.stringify({ developers: snapshot.count, written }));
    } finally {
      await closeDb(sql, 'developer-directory');
    }
  }
}
