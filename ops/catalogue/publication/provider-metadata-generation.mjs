import { steamMetadataSlot } from './hosted-provider-regeneration.mjs';
import {validRoutingVersion} from './cloudflare-routing.mjs';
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
import { steamReviewSummaryForApp } from '../../../src/lib/external/steam-review-summary.mjs';
import { isPublicContentAllowed } from '../../../src/lib/utils/public-safety.mjs';
import { isSteamPortraitArtwork, needsProviderPortrait } from '../../../src/lib/utils/artwork-policy.mjs';
import { createSearchSource, searchSourceInsert } from '../database/search-source-index.mjs';
import { reviewedGameMetadata } from '../../../src/lib/utils/reviewed-game-metadata.mjs';
import { isLegacySharedSteamListing } from '../../../src/lib/utils/steam-identity.mjs';
import { CANONICAL_PLATFORMS } from '../../../src/lib/utils/platform.ts';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9-]{1,100}$/;
const sha = /^[a-f0-9]{64}$/;
const day = 86_400_000;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const authoritativeFields = ['score', 'review_count', 'user_score', 'verdict_score', 'confidence', 'community_score',
  'critic_score', 'critic_source_count', 'steam_total_count', 'score_source', 'rawg_metacritic', 'rawg_rating',
  'igdb_rating', 'is_provisional', 'verdict_label', 'verdict_summary', 'pros', 'cons'];
import { storeReleases } from '../../../src/lib/utils/store-release-history.mjs';

const reviewedProjectionFields = new Set(['monetization', 'is_free', 'release_date', 'release_status', 'platforms']);

function readSource(sql, id, steam = false, presentation = false) {
  return sql.begin('read only', async tx => {
    await tx.unsafe("SET LOCAL lock_timeout='250ms'; SET LOCAL statement_timeout='1500ms'; SET LOCAL transaction_timeout='4500ms'").simple();
    const [row] = await tx`SELECT id,slug,rawg_id,header_image,description,screenshots,is_adult,
      igdb_summary,wikipedia_excerpt,release_date::text,release_status,title,genres,tags,score,review_count,user_score,verdict_score,confidence,
      community_score,critic_score,critic_source_count,steam_total_count,score_source,rawg_metacritic,rawg_rating,
      igdb_rating,is_provisional,verdict_label,verdict_summary,pros,cons
      ${steam ? tx`, steam_app_id, last_enriched_at, cover_image, is_featured_manual` : tx``}
      ${presentation ? tx`, developer, monetization, is_free, igdb_id, platforms` : tx``} FROM public.games WHERE id=${id}::uuid`;
    return row ?? null;
  });
}

function normalizedSource(row) {
  const id = Number(row?.rawg_id);
  return row ? { ...row, rawg_id: Number.isSafeInteger(id) && id > 0 ? id : null } : null;
}

function planSteamMetadata(detail, source, fields, providerId, observedAt) {
  if (!source || detail.id !== source.id || detail.slug !== source.slug ||
      isLegacySharedSteamListing(detail.slug, providerId) ||
      detail.is_adult || source.is_adult || !isPublicContentAllowed(source) || Number(source.steam_app_id) !== providerId ||
      Number(detail.steam_app_id) !== providerId || Date.parse(source.last_enriched_at ?? '') >= observedAt) return {};
  const summary = steamReviewSummaryForApp({ ...fields.steam_review_summary, appId: providerId, observedAt }, providerId, observedAt);
  const previous = detail.steam_review_summary;
  const changedReviews = summary && (previous?.observedAt ?? 0) < observedAt &&
    !['total', 'positive', 'negative', 'label'].every(key => previous?.[key] === summary[key]);
  const cover = fields.steam_cover_image;
  const changedCover = !source.is_featured_manual && isSteamPortraitArtwork(cover, providerId) &&
    needsProviderPortrait(detail.cover_image, providerId) && (detail.cover_image || '') === (source.cover_image || '');
  return { ...(changedReviews && { steam_review_summary: summary }), ...(changedCover && { cover_image: cover }) };
}

async function reviewedPresentation(db, sql, target, denied, signedPatch) {
  assert.match(target, slug);
  const row = await db.prepare('SELECT id,slug,detail FROM game WHERE slug=?').bind(target).first();
  if (!row || !uuid.test(row.id) || row.slug !== target || denied.includes(row.id)) return null;
  const record = JSON.parse(row.detail);
  if (record.id !== row.id || record.slug !== target || record.is_adult || !isPublicContentAllowed(record)) return null;
  const incumbentPatch = reviewedGameMetadata(record);
  const source = normalizedSource(await readSource(sql, row.id, true, true));
  if (!source || source.id !== row.id || source.slug !== target || source.is_adult || !isPublicContentAllowed(source)) return null;
  const patch = reviewedGameMetadata(source);
  if (migrationDigest(patch) !== migrationDigest(incumbentPatch)) {
    // A signed retry can observe its own D1 write. Keep every nonmaterialized
    // approval and require the original source evidence and provider identity.
    if (!signedPatch || migrationDigest(patch) !== migrationDigest(signedPatch) ||
        Number(source.steam_app_id ?? 0) !== Number(record.steam_app_id ?? 0)) return null;
    const remaining = Object.fromEntries(Object.entries(patch).filter(([key, value]) =>
      !reviewedProjectionFields.has(key) || migrationDigest(record[key] ?? null) !== migrationDigest(value)));
    if (migrationDigest(remaining) !== migrationDigest(incumbentPatch)) return null;
  }
  // Keep Steam ownership unchanged and reject conflicting existing mappings.
  // A console-only listing can qualify on an exact shared RAWG or IGDB identity.
  let providerId = Number(record.steam_app_id ?? 0);
  if (!Object.keys(patch).length) {
    const mappingKeys = ['steam_app_id', 'igdb_id', 'rawg_id'];
    if (Number(source.steam_app_id ?? 0) !== providerId || isLegacySharedSteamListing(target, providerId)) return null;
    const pairs = mappingKeys.map(key => [Number(record[key]), Number(source[key])]);
    if (pairs.some(([previous, current]) => previous > 0 && current > 0 && previous !== current)) return null;
    providerId = pairs.find(([previous, current]) => Number.isSafeInteger(previous) && previous > 0 && previous === current)?.[0];
    if (!providerId) return null;
  }
  const milestone = storeReleases.find(item => item.id === row.id && item.full && item.previous);
  if (milestone && (source.steam_app_id !== milestone.app || providerId !== milestone.app ||
      source.rawg_id !== milestone.rawg || record.rawg_id !== milestone.rawg ||
      patch.release_date !== milestone.full || patch.release_status !== 'released' ||
      ![milestone.previous, milestone.full].includes(source.release_date) ||
      ![milestone.previous, milestone.full].includes(record.release_date) ||
      (milestone.free && (!patch.is_free || !record.is_free || record.monetization !== 'Free')))) return null;
  const studio = patch.developer || (milestone && record.developer) ? developerSlug(record.developer) : undefined;
  return { record: { ...record, ...Object.fromEntries(authoritativeFields.map(key => [key, source[key]])),
    release_date: source.release_date, release_status: source.release_status }, raw: row.detail,
    proof: { id: row.id, slug: target, providerId, sourceSha256: migrationDigest(source),
      evidenceSha256: migrationDigest(milestone ? { milestone, patch } : patch), patch,
      ...(milestone && { releaseCorrections: true, previousYear: milestone.previous.slice(0, 4) }), ...(studio && { studio }) } };
}

// The four protected preparation slots fall at 01, 07, 13 and 19 UTC.
// Rotate by the six-hour slot, matching the provider evidence collector.
export { steamMetadataSlot };

export async function findProviderMetadata({ db, sql, active, state, now, steamEnabled = false, steamPairs = false, releaseCorrections = false, portraitSlug, presentationSlug }) {
  if (presentationSlug) {
    const reviewed = await reviewedPresentation(db, sql, presentationSlug, state.denied);
    return reviewed && { record: reviewed.record,
      refresh: { kind: 'reviewed-presentation', baseGeneration: active.generation, observedAt: now, ...reviewed.proof } };
  }
  if (steamEnabled && (portraitSlug || steamMetadataSlot(now))) {
    const steam = await db.prepare(`SELECT g.id,g.slug,g.detail,e.provider_id AS providerId,e.observed_at AS observedAt,e.fields
      FROM catalogue_provider_evidence e JOIN game g ON g.id=e.game_id
      WHERE e.provider='steam' AND e.observed_at>? AND e.observed_at<=?
        ${portraitSlug ? 'AND g.slug=?' : ''}
        AND e.provider_id=CAST(g.detail->>'steam_app_id' AS INTEGER)
        AND ((e.fields->>'steam_review_summary' IS NOT NULL AND e.observed_at>coalesce(g.detail->'steam_review_summary'->>'observedAt',0))
          OR (e.fields->>'steam_cover_image' IS NOT NULL AND coalesce(g.detail->>'cover_image','')<>e.fields->>'steam_cover_image'))
      ORDER BY e.observed_at DESC,g.id LIMIT 2`).bind(now - day, now, ...(portraitSlug ? [portraitSlug] : [])).all();
    const changes = [];
    for (const record of steam.results) {
      if (!uuid.test(record.id) || !slug.test(record.slug) || state.denied.includes(record.id)) continue;
      const detail = JSON.parse(record.detail);
      const authoritative = normalizedSource(await readSource(sql, record.id, true));
      const fields = JSON.parse(record.fields);
      const patch = planSteamMetadata(detail, authoritative, fields, record.providerId, record.observedAt);
      if (!Object.keys(patch).length) continue;
      const change = {
        record: { ...detail, ...Object.fromEntries(authoritativeFields.map(key => [key, authoritative[key]])) },
        refresh: { kind: 'steam-reviews', baseGeneration: active.generation, id: record.id, slug: record.slug,
          providerId: record.providerId, observedAt: record.observedAt, evidenceSha256: migrationDigest(fields),
          sourceSha256: migrationDigest(authoritative), patch },
      };
      if (!steamPairs || portraitSlug) return change;
      changes.push(change);
    }
    if (changes.length === 2 && changes[0].refresh.providerId !== changes[1].refresh.providerId &&
        changes[0].refresh.slug !== changes[1].refresh.slug && changes[0].refresh.id !== changes[1].refresh.id) {
      changes.sort((a, b) => a.refresh.slug < b.refresh.slug ? -1 : 1);
      return { records: changes.map(change => change.record),
        refresh: { kind: 'steam-metadata-pair', entries: changes.map(change => change.refresh) } };
    }
    if (changes.length) return changes[0];
  }
  if (portraitSlug) return null;
  const records = await db.prepare(`SELECT g.id,g.slug,g.detail,e.provider_id AS providerId,e.observed_at AS observedAt,e.fields
    FROM catalogue_provider_evidence e JOIN game g ON g.id=e.game_id
    WHERE e.provider='rawg' AND e.observed_at>? AND e.observed_at<=?
      AND e.provider_id=CAST(g.detail->>'rawg_id' AS INTEGER) AND (
        (e.fields->>'rawg_description' IS NOT NULL AND trim(coalesce(g.detail->>'description',''))='') OR
        (e.fields->>'rawg_header_image' IS NOT NULL AND coalesce(g.detail->>'header_image','')='') OR
        (e.fields->'rawg_screenshots' IS NOT NULL AND coalesce(json_array_length(g.detail->'screenshots'),0)=0) OR
        (e.fields->>'rawg_release_date' IS NOT NULL AND (
          e.fields->>'rawg_release_date'<>g.detail->>'release_date'
            AND (?=1 OR substr(e.fields->>'rawg_release_date',1,4)=substr(g.detail->>'release_date',1,4)) OR
          ?=1 AND (g.detail->>'release_date' IS NULL OR replace(g.detail->>'release_status','_',' ') IN
            ('announced','upcoming','coming soon','unreleased','early access')))))
    ORDER BY e.observed_at DESC,g.id LIMIT 4`).bind(now - day, now, +releaseCorrections, +releaseCorrections).all();
  for (const record of records.results) {
    if (!uuid.test(record.id) || !slug.test(record.slug) || state.denied.includes(record.id)) continue;
    const detail = JSON.parse(record.detail);
    const authoritative = normalizedSource(await readSource(sql, record.id));
    const fields = JSON.parse(record.fields);
    const patch = planMissingProviderMetadata(detail, authoritative, fields, record.providerId, releaseCorrections, now);
    if (Object.keys(patch).length) return {
      record: { ...detail, ...Object.fromEntries(authoritativeFields.map(key => [key, authoritative[key]])) },
      refresh: { kind: 'rawg-metadata', baseGeneration: active.generation, id: record.id, slug: record.slug,
        providerId: record.providerId, observedAt: record.observedAt, evidenceSha256: migrationDigest(fields),
        sourceSha256: migrationDigest(authoritative), patch,
        ...(releaseCorrections && patch.release_date && { releaseCorrections: true, previousYear: detail.release_date?.slice(0, 4) ?? null }),
        ...(patch.release_date && { studio: developerSlug(detail.developer) }) },
    };
  }
  return null;
}

export async function renderProviderMetadata(db, change, checkpoint, state, browser) {
  const { record, refresh } = change;
  const entries = metadataEntries(refresh);
  const records = change.records ?? [record];
  assert.ok(records.length === entries.length && records.every((row, index) =>
    row.id === entries[index].id && row.slug === entries[index].slug &&
    checkpoint.hashes[`game/${row.slug}.html`] && !state.denied.includes(row.id)), 'Existing game route is outside the certified inventory');
  // The reviewed renderer applies the exact approved fields. Keep the
  // original developer key so the existing certified hub can be updated.
  const games = records.map((row, index) => entries[index].kind === 'reviewed-presentation' ? row : { ...row, ...entries[index].patch });
  if (refresh.studio) {
    assert.ok(checkpoint.hashes[`developers/${refresh.studio}.html`], 'The affected developer route is outside the accepted inventory');
    const { results } = await db.prepare(`SELECT g.id,g.detail FROM facet f JOIN game g ON g.id=f.game_id
      WHERE f.kind='developer' AND f.key=? ORDER BY f.rank LIMIT 500`).bind(refresh.studio).all();
    assert.ok(results.length < 500, 'The affected developer inventory exceeds its read bound');
    games.push(...results.filter(row => row.id !== record.id && !state.denied.includes(row.id)).map(row => JSON.parse(row.detail)));
  }
  const parent = mkdtempSync(join(tmpdir(), 'verdict-existing-metadata-'));
  const input = join(parent, 'input.json');
  writeFileSync(input, JSON.stringify({ games, gameSlugs: records.map(row => row.slug), developerSlugs: refresh.studio ? [refresh.studio] : [] }), { flag: 'wx' });
  return renderCatalogueDocuments(input, join(parent, 'next'), browser);
}

export function metadataEntries(refresh) {
  if (refresh.kind !== 'steam-metadata-pair') return [refresh];
  const entries = refresh.entries;
  assert.ok(Array.isArray(entries) && entries.length === 2 && entries.every(entry => entry?.kind === 'steam-reviews' &&
    !entry.studio && Number.isSafeInteger(entry.providerId) && entry.providerId > 0 &&
    uuid.test(entry.id) && slug.test(entry.slug) && entry.patch &&
    Object.keys(entry.patch).length > 0 && Object.keys(entry.patch).every(key => ['cover_image','steam_review_summary'].includes(key))) &&
    entries[0].id !== entries[1].id && entries[0].providerId !== entries[1].providerId && entries[0].slug < entries[1].slug,
  'Steam metadata pair is outside its exact scope');
  return entries;
}

export function metadataRolloverWindow(refresh, candidateFrom, candidateUntil, expiresAt, now) {
  const nextDay = Math.floor(candidateFrom / day) * day + day;
  if (now < candidateUntil || now < nextDay || now >= nextDay + day ||
      !metadataEntries(refresh).every(entry => entry.kind !== 'reviewed-presentation' &&
        entry.observedAt <= now && now - entry.observedAt < day)) return null;
  const until = Math.min(now + 30 * 60_000, expiresAt - 15 * 60_000);
  return until - now >= 5 * 60_000 ? { from: now, until } : null;
}

function metadataRoutes(refresh) {
  return metadataEntries(refresh).flatMap(entry =>
    ['/game/' + entry.slug, ...(entry.studio ? ['/developers/' + entry.studio] : [])]);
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
  const entries = metadataEntries(refresh);
  assert.ok(entries.every(entry => entry.baseGeneration === active.generation && uuid.test(entry.id) && slug.test(entry.slug) &&
    sha.test(entry.evidenceSha256) && sha.test(entry.sourceSha256) && !state.denied.includes(entry.id) &&
    sha.test(baseline[`game/${entry.slug}.html`] ?? '') && sha.test(hashes[`game/${entry.slug}.html`] ?? '') &&
    baseline[`game/${entry.slug}.html`] !== hashes[`game/${entry.slug}.html`]) &&
    state.epoch === active.epoch && state.pending === 0 && migrationDigest(baseline) === active.assetSha256 &&
    baseline['sitemap-catalogue.xml'] === active.sitemapSha256 && Object.keys(hashes).length <= 20_000,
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
  if (!visible.some(path => path.startsWith('/developers/'))) {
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
  assert.ok(validRoutingVersion(routingVersion) && validRoutingVersion(stagedRoutingVersion) &&
    routingVersion.startsWith('cf_') === stagedRoutingVersion.startsWith('cf_') &&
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
  const entries = metadataEntries(refresh);
  assert.ok(entries.every(entry => entry.baseGeneration === active.generation && !denied.includes(entry.id) &&
    clock() >= entry.observedAt && clock() - entry.observedAt < day) && migrationDigest(refresh) === plan.manifest.artifacts.d1 &&
    plan.manifest.artifacts.vercel === migrationDigest(candidate.stagedRoutingVersion ?? active.routingVersion) &&
    successor.sitemapSha256 === active.sitemapSha256 && successor.projectionSha256 === active.projectionSha256 &&
    migrationDigest(canaries.changedDocuments) === migrationDigest(documents) &&
    (entries.length === 1 || metadataRoutes(refresh).every(path => sha.test(documents[path] ?? '') && canaries.visible?.includes(path))),
  'Provider metadata receipt is outside its signed scope');
  if (entries.length === 1) return verifyMetadataEntry(db, sql, entries[0], active, denied, clock);
  const proofs = [];
  for (const entry of entries) proofs.push(await verifyMetadataEntry(db, sql, entry, active, denied, clock));
  assert.ok(proofs.every(proof => proof.applied === proofs[0].applied), 'Steam metadata pair is partially applied');
  return { applied: proofs[0].applied, proofs };
}

async function verifyMetadataEntry(db, sql, refresh, active, denied, clock) {
  if (refresh.kind === 'reviewed-presentation') {
    const reviewed = await reviewedPresentation(db, sql, refresh.slug, denied, refresh.patch);
    assert.deepEqual(reviewed && { ...reviewed.proof, kind: 'reviewed-presentation', baseGeneration: active.generation,
      observedAt: refresh.observedAt }, refresh, 'Reviewed presentation or authoritative record changed before activation');
    const patch = Object.fromEntries(Object.entries(refresh.patch).filter(([key]) => reviewedProjectionFields.has(key)));
    if (!Object.keys(patch).length) return { applied: true };
    const detail = JSON.parse(reviewed.raw);
    const next = { ...detail, ...patch };
    if (Object.entries(patch).every(([key, value]) => migrationDigest(detail[key] ?? null) === migrationDigest(value))) {
      if (refresh.releaseCorrections) {
        const { results } = await db.prepare(`SELECT g.card->>'release_date' AS day, g.card->>'release_status' AS status,
          s.evidence->>'release_date' AS search_day, s.evidence->>'release_status' AS search_status
          FROM game g JOIN search_source s ON s.evidence->>'id'=g.id WHERE g.id=? LIMIT 2`).bind(refresh.id).all();
        assert.deepEqual(results.map(row => [row.day, row.status, row.search_day, row.search_status]),
          [[patch.release_date, patch.release_status, patch.release_date, patch.release_status]]);
        if (changesYear(refresh)) await verifyReleaseYear(db, refresh);
      }
      if (patch.monetization) await verifyReviewedMonetization(db, refresh.id, patch.monetization);
      if (patch.platforms) await verifyReviewedPlatforms(db, refresh.id, patch.platforms);
      return { applied: true };
    }
    return { applied: false, previous: reviewed.raw, next: JSON.stringify(next),
      monetizationChanged: Boolean(patch.monetization && patch.monetization !== detail.monetization) };
  }
  const steam = refresh.kind === 'steam-reviews';
  const row = await db.prepare(`SELECT g.detail,e.observed_at,e.fields FROM game g
    JOIN catalogue_provider_evidence e ON e.game_id=g.id AND e.provider=?
    WHERE g.id=? AND g.slug=? AND e.provider_id=?`).bind(steam ? 'steam' : 'rawg', refresh.id, refresh.slug, refresh.providerId).first();
  const source = normalizedSource(await readSource(sql, refresh.id, steam));
  assert.ok(source && migrationDigest(source) === refresh.sourceSha256 &&
      row && row.observed_at === refresh.observedAt && migrationDigest(JSON.parse(row.fields)) === refresh.evidenceSha256,
    'Provider evidence or authoritative metadata changed before activation');
  const detail = JSON.parse(row.detail);
  const provenance = Object.fromEntries(Object.entries(refresh.patch).map(([key, value]) =>
    [key, { id: refresh.providerId, observedAt: refresh.observedAt, value }]));
  if (Object.entries(provenance).every(([key, proof]) =>
    migrationDigest(detail.published_metadata?.[key] ?? null) === migrationDigest(proof) &&
    migrationDigest(detail[key] ?? null) === migrationDigest(proof.value))) {
    if (refresh.patch.release_date || refresh.patch.cover_image) {
      const { results } = await db.prepare(`SELECT g.card->>'release_date' AS card,s.evidence->>'release_date' AS search,
        g.card->>'release_status' AS card_status,s.evidence->>'release_status' AS search_status,
        g.card->>'cover_image' AS card_cover,s.evidence->>'cover_image' AS search_cover
        FROM game g JOIN search_source s ON s.evidence->>'id'=g.id WHERE g.id=? LIMIT 2`).bind(refresh.id).all();
      assert.ok(results.length === 1 &&
        (!refresh.patch.release_date || results[0].card === refresh.patch.release_date && results[0].search === refresh.patch.release_date) &&
        (!refresh.patch.release_status || results[0].card_status === refresh.patch.release_status && results[0].search_status === refresh.patch.release_status) &&
        (!refresh.patch.cover_image || results[0].card_cover === refresh.patch.cover_image && results[0].search_cover === refresh.patch.cover_image),
        'The public metadata differs between the certified game and indexes');
      if (changesYear(refresh)) await verifyReleaseYear(db, refresh);
    }
    return { applied: true };
  }
  const fields = JSON.parse(row.fields);
  const patch = steam ? planSteamMetadata(detail, source, fields, refresh.providerId, refresh.observedAt)
    : planMissingProviderMetadata(detail, source, fields, refresh.providerId, refresh.releaseCorrections === true, clock());
  if (refresh.releaseCorrections) assert.equal(detail.release_date?.slice(0, 4) ?? null, refresh.previousYear);
  assert.deepEqual(patch, refresh.patch,
    'Provider refresh would overwrite an incumbent or editorial value');
  return { applied: false, previous: row.detail, evidenceRaw: row.fields, next: JSON.stringify({ ...detail, ...refresh.patch,
    published_metadata: { ...detail.published_metadata, ...provenance } }) };
}

export async function applyMetadataReceipt(db, sql, candidate, hold, clock = Date.now) {
  const proof = await verifyMetadataReceipt(db, sql, candidate, clock);
  if (proof.applied) return;
  const generation = candidate.successor.generation;
  const batchSha256 = migrationDigest({ purpose: 'publish-provider-metadata', generation });
  const refresh = candidate.plan.manifest.providerMetadata.refresh;
  if (proof.proofs) {
    const entries = metadataEntries(refresh);
    const expected = entries.map((entry, index) => ({ id: entry.id, slug: entry.slug, app: entry.providerId,
      observed: entry.observedAt, detail: proof.proofs[index].previous, fields: proof.proofs[index].evidenceRaw,
      cover: entry.patch.cover_image ?? null }));
    const writes = 8;
    const permit = await hold({ batchSha256, writes });
    assert.ok(permit?.batchSha256 === batchSha256 && permit.rows === writes && clock() < Math.min(permit.deadline, candidate.until),
      'Steam metadata pair is outside its write permit');
    // A failed precondition has to throw inside the transaction. A zero-row
    // conditional UPDATE on its own would allow the other identity to commit.
    const guard = db.prepare(`SELECT CASE WHEN COUNT(*)=2 AND COUNT(DISTINCT g.id)=2 THEN 1 ELSE json('[') END AS ready
      FROM json_each(?) t JOIN game g ON g.id=t.value->>'id' AND g.slug=t.value->>'slug'
      JOIN catalogue_provider_evidence e ON e.game_id=g.id AND e.provider='steam' AND e.provider_id=t.value->>'app'
      WHERE g.detail=t.value->>'detail' AND e.fields=t.value->>'fields' AND e.observed_at=t.value->>'observed'
      AND (t.value->>'cover' IS NULL OR (SELECT count(*) FROM search_source s WHERE s.evidence->>'id'=g.id)=1)`)
      .bind(JSON.stringify(expected));
    const statements = entries.flatMap(({ id, patch }, index) => [
      db.prepare('UPDATE game SET detail=? WHERE id=?').bind(proof.proofs[index].next, id),
      ...(patch.cover_image ? [
        db.prepare("UPDATE game SET card=json_set(card,'$.cover_image',?) WHERE id=?").bind(patch.cover_image, id),
        db.prepare("UPDATE search_source SET evidence=json_set(evidence,'$.cover_image',?) WHERE evidence->>'id'=?").bind(patch.cover_image, id),
      ] : []),
    ]);
    const results = await db.batch([guard, ...statements]);
    assert.ok(results.every(result => result.success) &&
      results.reduce((total, result) => total + result.meta.rows_written, 0) <= writes &&
      (await verifyMetadataReceipt(db, sql, candidate, clock)).applied, 'The certified Steam metadata pair did not persist');
    return;
  }
  const { id, patch } = refresh;
  const reindex = patch.platforms ? await reviewedPlatformStatements(db, id, proof)
    : proof.monetizationChanged ? await reviewedMonetizationStatements(db, id, proof)
    : changesYear(refresh) ? await releaseYearStatements(db, refresh, proof) : [];
  const updateCards = patch.release_date || patch.release_status || patch.cover_image || patch.platforms || (refresh.kind === 'reviewed-presentation' && patch.monetization);
  const writes = reindex.length ? 256 : updateCards ? 4 : 2;
  const permit = await hold({ batchSha256, writes });
  assert.ok(permit?.batchSha256 === batchSha256 && permit.rows === writes && clock() < Math.min(permit.deadline, candidate.until),
    'Provider metadata is outside its write permit');
  const statements = [db.prepare('UPDATE game SET detail=? WHERE id=? AND detail=?').bind(proof.next, id, proof.previous)];
  if (updateCards) {
    const cardFields = JSON.stringify(Object.fromEntries(Object.entries(patch)
      .filter(([key]) => ['cover_image', 'release_date', 'release_status', 'is_provisional', 'verdict_label', 'monetization', 'platforms'].includes(key))));
    statements.push(db.prepare("UPDATE game SET card=json_patch(card,?) WHERE id=? AND detail=?")
      .bind(cardFields, id, proof.next));
    statements.push(db.prepare(`UPDATE search_source SET evidence=json_patch(evidence,?)
      WHERE evidence->>'id'=? AND EXISTS(SELECT 1 FROM game WHERE id=? AND detail=?)`)
      .bind(cardFields, id, id, proof.next));
    statements.push(...reindex);
  }
  const results = await db.batch(statements);
  assert.ok(results.reduce((total, result) => total + result.meta.rows_written, 0) <= writes &&
      (await verifyMetadataReceipt(db, sql, candidate, clock)).applied,
    'The certified metadata did not persist');
}

async function verifyReviewedPlatforms(db, id, platforms) {
  const { ordinal, rank, browsable } = await releaseIndexRow(db, id);
  const row = await db.prepare(`SELECT card->'platforms' AS card, facets->'platform' AS facets,
      (SELECT json_group_array(key) FROM facet WHERE kind='platform' AND rank=? AND game_id=g.id) AS keys
    FROM game g WHERE id=?`).bind(rank, id).first();
  const expected = platforms.map(platform => platform.toLowerCase()).sort();
  const tokens = await Promise.all(CANONICAL_PLATFORMS.map(async platform =>
    await hasSearchFacet(db, ordinal, platformSearchToken(platform)) === platforms.includes(platform)));
  assert.ok(row && tokens.every(Boolean) && migrationDigest(JSON.parse(row.card)) === migrationDigest(platforms)
    && migrationDigest(JSON.parse(row.facets).sort()) === migrationDigest(expected)
    && migrationDigest(JSON.parse(row.keys).sort()) === migrationDigest(browsable ? expected : []), 'Reviewed platform indexes differ');
}

function platformSearchToken(platform) {
  return `|p:${encodeURIComponent(platform)}|`;
}

async function reviewedPlatformStatements(db, id, proof) {
  const { ordinal, rank, browsable } = await releaseIndexRow(db, id);
  const { platforms: old } = JSON.parse(proof.previous);
  const { platforms: current } = JSON.parse(proof.next);
  const seen = await Promise.all(old.map(platform => hasSearchFacet(db, ordinal, platformSearchToken(platform))));
  assert.ok(seen.every(Boolean), 'The incumbent Search platform evidence changed');
  const keys = JSON.stringify(current.map(platform => platform.toLowerCase()));
  const guard = 'EXISTS(SELECT 1 FROM game WHERE id=? AND detail=?)';
  return [
    db.prepare("UPDATE game SET facets=json_set(facets,'$.platform',json(?)) WHERE id=? AND detail=?").bind(keys, id, proof.next),
    db.prepare("DELETE FROM facet WHERE kind='platform' AND rank=? AND game_id=? AND " + guard).bind(rank, id, id, proof.next),
    ...(browsable ? [db.prepare("INSERT INTO facet(kind,key,rank,game_id) SELECT 'platform',value,?,? FROM json_each(?) WHERE " + guard)
      .bind(rank, id, keys, id, proof.next)] : []),
    ...await searchTextReplacement(db, id, ordinal, proof, guard),
  ];
}

async function verifyReviewedMonetization(db, id, monetization) {
  const { rank, browsable } = await releaseIndexRow(db, id);
  const key = monetization.toLowerCase();
  const row = await db.prepare(`SELECT card->>'monetization' AS card,facets->'monetization' AS facets,
      (SELECT json_group_array(key) FROM facet WHERE kind='monetization' AND rank=? AND game_id=g.id) AS keys
      FROM game g WHERE id=?`).bind(rank, id).first();
  assert.ok(row?.card === monetization &&
    migrationDigest(JSON.parse(row.facets)) === migrationDigest([key]) &&
    migrationDigest(JSON.parse(row.keys)) === migrationDigest(browsable ? [key] : []), 'Reviewed monetization indexes differ');
}

async function reviewedMonetizationStatements(db, id, proof) {
  // Never reconstruct delete terms for the legacy contentless text index.
  // Monetization-filtered searches use the authoritative application query.
  const { rank, browsable } = await releaseIndexRow(db, id);
  const next = JSON.parse(proof.next);
  const key = next.monetization.toLowerCase();
  const guard = 'EXISTS(SELECT 1 FROM game WHERE id=? AND detail=?)';
  return [
    db.prepare("UPDATE game SET facets=json_set(facets,'$.monetization',json(?)) WHERE id=? AND detail=?").bind(JSON.stringify([key]), id, proof.next),
    db.prepare("DELETE FROM facet WHERE kind='monetization' AND rank=? AND game_id=? AND " + guard).bind(rank, id, id, proof.next),
    ...(browsable ? [db.prepare("INSERT INTO facet(kind,key,rank,game_id) SELECT 'monetization',?,?,? WHERE " + guard)
      .bind(key, rank, id, id, proof.next)] : []),
  ];
}

function changesYear(refresh) {
  return refresh.releaseCorrections === true && refresh.patch.release_date?.slice(0, 4) !== refresh.previousYear;
}

async function releaseIndexRow(db, id) {
  const { results } = await db.prepare(`SELECT g.rank,s.ordinal,
    EXISTS(SELECT 1 FROM facet f WHERE f.kind='browse' AND f.rank=g.rank AND f.game_id=g.id) AS browsable
    FROM game g JOIN search_source s ON s.evidence->>'id'=g.id WHERE g.id=? LIMIT 2`).bind(id).all();
  assert.ok(results.length === 1 && Number.isSafeInteger(results[0].ordinal), 'Expected one existing release index row');
  return results[0];
}

async function hasSearchFacet(db, ordinal, key) {
  // D1 can return an unrelated FTS hit when rowid and MATCH are pushed into
  // the virtual table together. Evaluate the ordinal on the returned rows.
  const match = await db.prepare('SELECT rowid AS ordinal FROM search_text WHERE search_text MATCH ? AND +rowid=? LIMIT 1')
    .bind('facets : "' + key + '"', ordinal).first();
  return match?.ordinal === ordinal;
}

async function verifyReleaseYear(db, refresh) {
  const { id, previousYear, patch } = refresh;
  const { ordinal, rank, browsable } = await releaseIndexRow(db, id);
  const year = patch.release_date.slice(0, 4);
  const [current, old, facet] = await Promise.all([
    hasSearchFacet(db, ordinal, '|y:' + year + '|'),
    previousYear ? hasSearchFacet(db, ordinal, '|y:' + previousYear + '|') : false,
    db.prepare(`SELECT g.facets, (SELECT json_group_array(key) FROM facet
      WHERE kind='year' AND rank=? AND game_id=g.id) AS keys FROM game g WHERE g.id=?`).bind(rank, id).first(),
  ]);
  assert.ok(current && !old && migrationDigest(JSON.parse(facet.facets).year) === migrationDigest([year]) &&
    migrationDigest(JSON.parse(facet.keys)) === migrationDigest(browsable ? [year] : []),
  'The release year is not consistent across Search and Browse indexes');
}

async function releaseYearStatements(db, refresh, proof) {
  const { id, patch, previousYear } = refresh;
  const { ordinal, rank, browsable } = await releaseIndexRow(db, id);
  const year = patch.release_date.slice(0, 4);
  assert.ok(!previousYear || await hasSearchFacet(db, ordinal, '|y:' + previousYear + '|'), 'The incumbent Search year changed');
  const guard = 'EXISTS(SELECT 1 FROM game WHERE id=? AND detail=?)';
  return [
    db.prepare("UPDATE game SET facets=json_set(facets,'$.year',json(?)) WHERE id=? AND detail=?")
      .bind(JSON.stringify([year]), id, proof.next),
    db.prepare("DELETE FROM facet WHERE kind='year' AND rank=? AND game_id=? AND " + guard)
      .bind(rank, id, id, proof.next),
    ...(browsable ? [db.prepare("INSERT INTO facet(kind,key,rank,game_id) SELECT 'year',?,?,? WHERE " + guard)
      .bind(year, rank, id, id, proof.next)] : []),
    ...await searchTextReplacement(db, id, ordinal, proof, guard),
  ];
}

async function searchTextReplacement(db, id, ordinal, proof, guard) {
  const [android, ios] = await Promise.all(['Android', 'iOS'].map(platform => hasSearchFacet(db, ordinal, '|mobile:' + platform + '|')));
  const mobile = [android && '|mobile:Android|', ios && '|mobile:iOS|'].filter(Boolean);
  const text = record => {
    const row = createSearchSource([record], undefined, [[id, ordinal]]).texts[0];
    row[4] = [row[4], ...mobile].filter(Boolean).join(' ');
    return row;
  };
  const oldText = text(JSON.parse(proof.previous));
  const newText = text(JSON.parse(proof.next));
  return [
    db.prepare("INSERT INTO search_text(search_text,rowid,title,developer,publisher,facets,shorts) SELECT 'delete',?,?,?,?,?,? WHERE " + guard)
      .bind(...oldText, id, proof.next),
    db.prepare(searchSourceInsert.texts.replace('VALUES (?,?,?,?,?,?)', 'SELECT ?,?,?,?,?,? WHERE ' + guard))
      .bind(...newText, id, proof.next),
  ];
}
