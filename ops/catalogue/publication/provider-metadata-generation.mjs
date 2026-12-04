import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { renderCatalogueDocuments } from '../app/static-proof/render-documents.mjs';
import { developerSlug } from '../database/catalogue-d1.mjs';
import { extendScopedDocuments } from './extend-scoped-documents.mjs';
import { migrationDigest } from './reconcile-current-data.mjs';
import { planMissingProviderMetadata } from './provider-metadata-fields.mjs';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9-]{1,100}$/;
const sha = /^[a-f0-9]{64}$/;
const day = 86_400_000;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const authoritativeFields = ['score', 'review_count', 'user_score', 'verdict_score', 'confidence', 'critic_score',
  'score_source', 'rawg_metacritic', 'igdb_rating', 'is_provisional', 'verdict_label', 'verdict_summary', 'pros', 'cons'];

function readSource(sql, id) {
  return sql.begin('read only', async tx => {
    await tx.unsafe("SET LOCAL lock_timeout='250ms'; SET LOCAL statement_timeout='1500ms'; SET LOCAL transaction_timeout='4500ms'").simple();
    const [row] = await tx`SELECT id,slug,rawg_id,header_image,description,screenshots,is_adult,
      igdb_summary,wikipedia_excerpt,release_date::text,release_status,title,genres,tags,score,review_count,user_score,verdict_score,confidence,critic_score,score_source,
      rawg_metacritic,igdb_rating,is_provisional,verdict_label,verdict_summary,pros,cons FROM public.games WHERE id=${id}::uuid`;
    return row ?? null;
  });
}

function normalizedSource(row) {
  const id = Number(row?.rawg_id);
  return row ? { ...row, rawg_id: Number.isSafeInteger(id) && id > 0 ? id : null } : null;
}

export async function findProviderMetadata({ db, sql, active, state, now }) {
  const records = await db.prepare(`SELECT g.id,g.slug,g.detail,e.provider_id AS providerId,e.observed_at AS observedAt,e.fields
    FROM catalogue_provider_evidence e JOIN game g ON g.id=e.game_id
    WHERE e.provider='rawg' AND e.observed_at>? AND e.observed_at<=?
      AND e.provider_id=CAST(g.detail->>'rawg_id' AS INTEGER) AND (
        (e.fields->>'rawg_description' IS NOT NULL AND trim(coalesce(g.detail->>'description',''))='') OR
        (e.fields->>'rawg_header_image' IS NOT NULL AND coalesce(g.detail->>'header_image','')='') OR
        (e.fields->'rawg_screenshots' IS NOT NULL AND coalesce(json_array_length(g.detail->'screenshots'),0)=0) OR
        (e.fields->>'rawg_release_date'<>g.detail->>'release_date'
          AND substr(e.fields->>'rawg_release_date',1,4)=substr(g.detail->>'release_date',1,4)))
    ORDER BY e.observed_at DESC,g.id LIMIT 4`).bind(now - day, now).all();
  for (const record of records.results) {
    if (!uuid.test(record.id) || !slug.test(record.slug) || state.denied.includes(record.id)) continue;
    const detail = JSON.parse(record.detail);
    const authoritative = normalizedSource(await readSource(sql, record.id));
    const fields = JSON.parse(record.fields);
    const patch = planMissingProviderMetadata(detail, authoritative, fields, record.providerId);
    if (Object.keys(patch).length) return {
      record: { ...detail, ...Object.fromEntries(authoritativeFields.map(key => [key, authoritative[key]])) },
      refresh: { kind: 'rawg-metadata', baseGeneration: active.generation, id: record.id, slug: record.slug,
        providerId: record.providerId, observedAt: record.observedAt, evidenceSha256: migrationDigest(fields),
        sourceSha256: migrationDigest(authoritative), patch, ...(patch.release_date && { studio: developerSlug(detail.developer) }) },
    };
  }
  return null;
}

export async function renderProviderMetadata(db, change, checkpoint, state, browser) {
  const { record, refresh } = change;
  assert.ok(checkpoint.hashes[`game/${record.slug}.html`] && !state.denied.includes(record.id),
    'Existing game route is outside the certified inventory');
  const games = [{ ...record, ...refresh.patch }];
  if (refresh.studio) {
    assert.ok(checkpoint.hashes[`developers/${refresh.studio}.html`], 'The affected developer route is outside the accepted inventory');
    const { results } = await db.prepare(`SELECT g.id,g.detail FROM facet f JOIN game g ON g.id=f.game_id
      WHERE f.kind='developer' AND f.key=? ORDER BY f.rank LIMIT 500`).bind(refresh.studio).all();
    assert.ok(results.length < 500, 'The affected developer inventory exceeds its read bound');
    games.push(...results.filter(row => row.id !== record.id && !state.denied.includes(row.id)).map(row => JSON.parse(row.detail)));
  }
  const parent = mkdtempSync(join(tmpdir(), 'verdict-existing-metadata-'));
  const input = join(parent, 'input.json');
  writeFileSync(input, JSON.stringify({ games, gameSlugs: [record.slug], developerSlugs: refresh.studio ? [refresh.studio] : [] }), { flag: 'wx' });
  return renderCatalogueDocuments(input, join(parent, 'next'), browser);
}

function metadataRoutes(refresh) {
  return ['/game/' + refresh.slug, ...(refresh.studio ? ['/developers/' + refresh.studio] : [])];
}

export function prepareMetadataAssets({ active, refresh, baseline, rendered, bundle, state }) {
  const docs = metadataRoutes(refresh).map(path => path.slice(1));
  assert.deepEqual(rendered.routes, docs);
  const updated = { hashes: { ...baseline.hashes }, manifest: { ...baseline.manifest } };
  const bytes = new Map();
  const byHash = new Map();
  for (const [name, digest] of Object.entries(rendered.hashes)) {
    assert.ok(docs.includes(name.slice(0, -5)) && name.endsWith('.html') ||
        /^_next\/static\/[a-zA-Z0-9_./\[\]-]+\.(?:js|css|woff2?|ttf)$/.test(name),
      'The metadata package includes an unexpected asset');
    if (Object.hasOwn(updated.hashes, name) && name.startsWith('_next/static/')) {
      assert.equal(updated.hashes[name], digest, 'Provider metadata would modify immutable runtime assets');
    }
    const content = readFileSync(join(rendered.out, name));
    const extension = extname(name);
    const assetHash = hash(content.toString('base64') + extension.slice(1)).slice(0, 32);
    assert.equal(hash(content), digest);
    updated.hashes[name] = digest;
    updated.manifest['/' + name] = { hash: assetHash, size: content.length };
    byHash.set(assetHash, { name, extension, size: content.length });
    bytes.set(name, content);
  }
  return {
    updated,
    ...bindMetadataAssets({ active, baseline: baseline.hashes, hashes: updated.hashes, refresh, bundle, state }),
    retainedPackage: { manifest: updated.manifest, byHash, bytesFor: name => bytes.get(name) },
  };
}

export function bindMetadataAssets({ active, baseline, hashes, refresh, bundle, state }) {
  const routes = metadataRoutes(refresh);
  const docs = routes.map(path => path.slice(1) + '.html');
  const [name] = docs;
  assert.ok(refresh.baseGeneration === active.generation && uuid.test(refresh.id) && slug.test(refresh.slug) &&
    sha.test(refresh.evidenceSha256) && sha.test(refresh.sourceSha256) && !state.denied.includes(refresh.id) &&
    state.epoch === active.epoch && state.pending === 0 && migrationDigest(baseline) === active.assetSha256 &&
    baseline['sitemap-catalogue.xml'] === active.sitemapSha256 && sha.test(baseline[name] ?? '') &&
    sha.test(hashes[name] ?? '') && baseline[name] !== hashes[name] && Object.keys(hashes).length <= 20_000,
  'Provider metadata differs from its certified incumbent');
  const changed = Object.keys(hashes).filter(key => hashes[key] !== baseline[key]);
  assert.ok(Object.keys(baseline).every(key => Object.hasOwn(hashes, key)) &&
    docs.every(key => sha.test(baseline[key] ?? '') && sha.test(hashes[key] ?? '')) &&
    changed.every(key => docs.includes(key) || key.startsWith('_next/static/') && !Object.hasOwn(baseline, key)),
  'Provider metadata would change unrelated incumbent assets');
  const manifest = { sourceDigest: active.projectionSha256, epoch: state.epoch, expiresAt: active.expiresAt,
    tombstonesSha256: migrationDigest([...state.denied].sort()),
    artifacts: { d1: migrationDigest(refresh), static: migrationDigest(hashes), vercel: migrationDigest(active.routingVersion) },
    providerMetadata: { refresh, documents: Object.fromEntries(routes.map((route, index) => [route, hashes[docs[index]]])) } };
  const generation = migrationDigest(manifest);
  const plan = { manifest, generation, manifestSha256: generation, expectedActive: active.generation, upload: changed.sort(), omitted: [] };
  const runtime = changed.filter(key => key.startsWith('_next/static/')).map(key => '/' + key);
  const compiled = bundle && extendScopedDocuments(bundle, active.generation, generation, routes, runtime);
  if (compiled) assert.equal(compiled.added.length, 0, 'Provider metadata may change only an existing route');
  return { plan, bundle: compiled?.bundle, release: { ...active, generation, assetSha256: manifest.artifacts.static } };
}

export function makeMetadataCandidate({ plan, release, staged, current, from, until }) {
  const { refresh, documents } = plan.manifest.providerMetadata;
  const visible = metadataRoutes(refresh);
  if (visible.length === 1) {
    const incumbent = current.canaries.visible.find(path => path.startsWith('/developers/'));
    assert.ok(incumbent, 'Metadata releases require an incumbent developer canary');
    visible.push(incumbent);
  }
  return { kind: 'generation', plan, active: { ...current.successor, routingVersion: release.routingVersion },
    successor: { ...release, ...staged }, source: current.source, denied: current.denied, from, until,
    canaries: { visible, denied: current.canaries.denied, changedDocuments: documents, runtime: true } };
}

export function revalidateMetadataCanaries(candidate, developer, activeAssets, stagedAssets, routingVersion) {
  const stagedRoutingVersion = candidate.stagedRoutingVersion ?? candidate.active.routingVersion;
  assert.ok(/^dpl_[a-zA-Z0-9]{6,}$/.test(routingVersion) && /^dpl_[a-zA-Z0-9]{6,}$/.test(stagedRoutingVersion) &&
    candidate.plan.manifest.artifacts.vercel === migrationDigest(stagedRoutingVersion) &&
    migrationDigest(activeAssets) === candidate.active.assetSha256 &&
    migrationDigest(stagedAssets) === candidate.successor.assetSha256,
  'Queued metadata must keep its original certified Worker and staged routing reference');
  const visible = [...candidate.canaries.visible];
  if (!visible.some(path => path.startsWith('/developers/'))) {
    const studio = developerSlug(developer ?? '');
    const path = '/developers/' + studio;
    const document = path.slice(1) + '.html';
    assert.ok(studio && !candidate.canaries.denied.includes(path) && sha.test(activeAssets[document] ?? '') &&
      activeAssets[document] === stagedAssets[document], 'No unchanged, certified developer canary for the metadata repair');
    visible.push(path);
  }
  return { ...candidate, stagedRoutingVersion, active: { ...candidate.active, routingVersion },
    successor: { ...candidate.successor, routingVersion }, canaries: { ...candidate.canaries, visible } };
}

export async function verifyMetadataReceipt(db, sql, candidate, clock = Date.now) {
  const { active, successor, plan, canaries, denied } = candidate;
  const { refresh, documents } = plan.manifest.providerMetadata;
  assert.ok(refresh.baseGeneration === active.generation && migrationDigest(refresh) === plan.manifest.artifacts.d1 &&
    plan.manifest.artifacts.vercel === migrationDigest(candidate.stagedRoutingVersion ?? active.routingVersion) &&
    successor.sitemapSha256 === active.sitemapSha256 && successor.projectionSha256 === active.projectionSha256 &&
    !denied.includes(refresh.id) && migrationDigest(canaries.changedDocuments) === migrationDigest(documents) &&
    clock() >= refresh.observedAt && clock() - refresh.observedAt < day,
  'Provider metadata receipt is outside its signed scope');
  const row = await db.prepare(`SELECT g.detail,e.observed_at,e.fields FROM game g
    JOIN catalogue_provider_evidence e ON e.game_id=g.id AND e.provider='rawg'
    WHERE g.id=? AND g.slug=? AND e.provider_id=?`).bind(refresh.id, refresh.slug, refresh.providerId).first();
  const source = normalizedSource(await readSource(sql, refresh.id));
  assert.ok(source && migrationDigest(source) === refresh.sourceSha256 &&
      row && row.observed_at === refresh.observedAt && migrationDigest(JSON.parse(row.fields)) === refresh.evidenceSha256,
    'Provider evidence or authoritative metadata changed before activation');
  const detail = JSON.parse(row.detail);
  const provenance = Object.fromEntries(Object.entries(refresh.patch).map(([key, value]) =>
    [key, { id: refresh.providerId, observedAt: refresh.observedAt, value }]));
  if (Object.entries(provenance).every(([key, proof]) =>
    migrationDigest(detail.published_metadata?.[key] ?? null) === migrationDigest(proof) &&
    migrationDigest(detail[key] ?? null) === migrationDigest(proof.value))) {
    if (refresh.patch.release_date) {
      const { results } = await db.prepare(`SELECT g.card->>'release_date' AS card,s.evidence->>'release_date' AS search
        FROM game g JOIN search_source s ON s.evidence->>'id'=g.id WHERE g.id=? LIMIT 2`).bind(refresh.id).all();
      assert.deepEqual(results, [{ card: refresh.patch.release_date, search: refresh.patch.release_date }],
        'The release date differs between the certified game and indexes');
    }
    return { applied: true };
  }
  assert.deepEqual(planMissingProviderMetadata(detail, source, JSON.parse(row.fields), refresh.providerId), refresh.patch,
    'Provider refresh would overwrite an incumbent or editorial value');
  return { applied: false, previous: row.detail, next: JSON.stringify({ ...detail, ...refresh.patch,
    published_metadata: { ...detail.published_metadata, ...provenance } }) };
}

export async function applyMetadataReceipt(db, sql, candidate, hold, clock = Date.now) {
  const proof = await verifyMetadataReceipt(db, sql, candidate, clock);
  if (proof.applied) return;
  const generation = candidate.successor.generation;
  const batchSha256 = migrationDigest({ purpose: 'publish-provider-metadata', generation });
  const { id, patch } = candidate.plan.manifest.providerMetadata.refresh;
  const writes = patch.release_date ? 4 : 2;
  const permit = await hold({ batchSha256, writes });
  assert.ok(permit?.batchSha256 === batchSha256 && permit.rows === writes && clock() < Math.min(permit.deadline, candidate.until),
    'Provider metadata is outside its write permit');
  const statements = [db.prepare('UPDATE game SET detail=? WHERE id=? AND detail=?').bind(proof.next, id, proof.previous)];
  if (patch.release_date) {
    statements.push(db.prepare("UPDATE game SET card=json_set(card,'$.release_date',?) WHERE id=? AND detail=?")
      .bind(patch.release_date, id, proof.next));
    statements.push(db.prepare(`UPDATE search_source SET evidence=json_set(evidence,'$.release_date',?)
      WHERE evidence->>'id'=? AND EXISTS(SELECT 1 FROM game WHERE id=? AND detail=?)`)
      .bind(patch.release_date, id, id, proof.next));
  }
  const results = await db.batch(statements);
  assert.ok(results.reduce((total, result) => total + result.meta.rows_written, 0) <= writes &&
      (await verifyMetadataReceipt(db, sql, candidate, clock)).applied,
    'The certified metadata did not persist');
}
