import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderCatalogueDocuments } from '../app/static-proof/render-documents.mjs';
import { developerSlug } from '../database/catalogue-d1.mjs';
import { slugify } from '../../../src/lib/utils/slug-format.mjs';
import { isPublicContentAllowed } from '../../../src/lib/utils/public-safety.mjs';
import { isSteamPortraitArtwork } from '../../../src/lib/utils/artwork-policy.mjs';
import { readHostedStaticCheckpoint, readUploadedModule, retainHostedStaticCheckpoint } from './hosted-static-provider.mjs';
import { readBoundedMultipart } from './hosted-recurring-renewal.mjs';
import { discoveryPublicationCandidate, prepareDiscoveryRelease, readIgdbDiscoveryOperator,
  stageDiscoveryRelease } from './prepare-discovery-release.mjs';
import { planDiscoveryIndexes } from './publish-discovery-indexes.mjs';
import { igdbDiscoveryHero } from '../../../scripts/lib/qualified-discovery-identity.mjs';

const sha = /^[a-f0-9]{64}$/;
const igdbCover = /^https:\/\/images\.igdb\.com\/igdb\/image\/upload\/t_cover_big_2x\/[a-zA-Z0-9_]{1,128}\.jpg$/;
const origin = 'https://www.verdict.games';
const day = 86400_000;
const recoveryWindow = 3 * 3_600_000;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function recentProposals(sql, runId = null) {
  return sql.begin('read only', async tx => {
    await tx.unsafe("SET LOCAL lock_timeout='250ms'; SET LOCAL statement_timeout='1500ms'; SET LOCAL transaction_timeout='4500ms'").simple();
    return tx`WITH recent AS MATERIALIZED (SELECT id,finished_at,metadata->'qualified_identity' AS proof
      FROM public.scheduler_runs WHERE job_name='refresh-upcoming-snapshot' AND status='success'
        AND started_at>=statement_timestamp()-interval '24 hours' ORDER BY started_at DESC LIMIT 6)
      SELECT id,finished_at,proof FROM recent WHERE proof->>'state'='qualified-private-proposal'
      AND (${runId}::uuid IS NULL OR id=${runId}::uuid)
      AND NOT EXISTS(SELECT FROM public.games g WHERE g.slug=proof#>>'{record,slug}') ORDER BY finished_at DESC, id`;
  });
}

function publicNewIdentity(proposal, now) {
  const published = proposal.finished_at.toISOString();
  const { record, digest, mappings } = proposal.proof;
  const { rawg_id, igdb_id, steam_app_id, slug, title, header_image, release_date, developer, is_free } = record;
  const igdb = rawg_id === null && Number.isSafeInteger(igdb_id) && igdb_id > 0;
  const rawg = igdb_id == null && Number.isSafeInteger(rawg_id) && rawg_id > 0;
  const consoleStore = igdb && steam_app_id === null ? record.console_store : null;
  const console = consoleStore?.provider === 'nintendo' && /^700100\d{8}$/.test(consoleStore.id ?? '') &&
    /^https:\/\/www\.nintendo\.com\/us\/store\/products\/[a-z0-9-]+\/$/.test(consoleStore.url ?? '') &&
    record.steam_url === null && consoleStore.releaseDate === release_date && record.platforms?.length === 1 &&
    ['Nintendo Switch', 'Nintendo Switch 2'].includes(consoleStore.platform) && record.platforms[0] === consoleStore.platform;
  assert.ok(now >= Date.parse(published) && sha.test(digest) &&
    (rawg || igdb) && (console || Number.isSafeInteger(steam_app_id) && steam_app_id > 0 && !record.console_store) &&
    typeof title === 'string' && title.length <= 160 && slug === slugify(title) && slug &&
    typeof developer === 'string' && isPublicContentAllowed(record), 'Discovery identity evidence is invalid');
  assert.deepEqual(mappings, [[igdb ? 'igdb' : 'rawg', String(igdb ? igdb_id : rawg_id)],
    console ? ['nintendo', consoleStore.id] : ['steam', String(steam_app_id)]], 'Discovery mappings do not agree');
  assert.ok(header_image === null || header_image === '' ||
    typeof header_image === 'string' && header_image.startsWith('https://'), 'Discovery artwork evidence is invalid');
  if (now - Date.parse(published) >= day) return { reason: 'expired-proposal' };
  if (!developerSlug(developer)) return { reason: 'missing-developer' };
  if (!header_image) return { reason: 'missing-artwork' };
  if (igdb && !igdbDiscoveryHero.test(header_image)) return { reason: 'invalid-igdb-hero' };
  if (igdb && !igdbCover.test(record.cover_image ?? '')) return { reason: 'invalid-igdb-cover' };
  const identifier = console ? `v3:nintendo:${igdb_id}:${consoleStore.id}` :
    igdb ? `v2:igdb:${igdb_id}:${steam_app_id}` : `v1:${rawg_id}:${steam_app_id}`;
  const hex = createHash('sha256').update('verdictgames:discovery:' + identifier).digest('hex');
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-8${hex.slice(17,20)}-${hex.slice(20, 32)}`;
  const provisional = !release_date || release_date > published.slice(0, 10);
  if (igdb && (record.release_status !== (provisional ? 'upcoming' : 'released') ||
      !/^\d{4}-\d{2}-\d{2}$/.test(release_date ?? ''))) return { reason: 'ambiguous-release-status' };
  const monetization = is_free === true ? 'Free' : is_free === false ? 'Paid' : 'Unknown';
  return { game: { ...record, id, igdb_id: igdb ? igdb_id : null,
    cover_image: igdb || isSteamPortraitArtwork(record.cover_image, steam_app_id) ? record.cover_image : header_image, header_image,
    steam_url: console ? null : `https://store.steampowered.com/app/${steam_app_id}/`, created_at: published, updated_at: published,
    screenshots: [], pros: [], cons: [], score: 0, review_count: 0, verdict_score: null, is_provisional: provisional,
    verdict_label: provisional ? 'COMING SOON' : 'NOT YET RATED', release_status: provisional ? 'upcoming' : 'released', monetization },
  runId: proposal.id, proposalDigest: digest, ...(igdb && { provider: 'igdb' }) };
}

export function selectDiscoveryIdentity(proposals, now, recoveryRunId) {
  const reasons = proposals.length ? {} : { 'no-qualified-proposal': 1 };
  for (const proposal of proposals) {
    assert.ok(!recoveryRunId || proposal.id === recoveryRunId, 'Inactive discovery upload requires its original receipt');
    const identity = publicNewIdentity(proposal, now);
    if (!identity.reason) return identity;
    reasons[identity.reason] = (reasons[identity.reason] ?? 0) + 1;
  }
  assert.ok(!recoveryRunId, 'Inactive discovery upload lacks its original qualified receipt');
  return { outcome: 'discovery-deferred', proposalsChecked: proposals.length, reasons };
}

async function readSitemap(generation, send) {
  const response = await send(origin + '/sitemap-catalogue.xml', { redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(7_000) });
  assert.ok(response.ok && response.headers.get('x-verdict-generation') === generation && response.body,
    'The accepted catalogue sitemap could not be read');
  let length = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    length += chunk.length;
    assert.ok(length <= 2 * 1024 * 1024, 'The accepted sitemap exceeds its read limit');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function prepareHostedDiscovery({ current, control, catalogue, cloud, ledger, source, quota, hold, config,
  readToken, writeToken, key, routingVersion, verifyActive, controlsSha256, apply, recoverOnly = false, igdbOperatorSha256,
  browser, send = fetch, clock = Date.now }) {
  const active = { ...current.successor, routingVersion, sourceControlsSha256: controlsSha256 };
  const latest = await cloud.readLatestVersion();
  if (recoverOnly && latest === active.workerVersion) return { outcome: 'discovery-no-inactive-upload' };
  let recovery;
  if (latest !== active.workerVersion) {
    const uploaded = await cloud.readVersion(latest);
    const binding = name => uploaded.resources?.bindings?.find(row => row.name === name && row.type === 'plain_text')?.text;
    const asset = binding('PUBLICATION_ASSET_SHA256');
    const checkpoint = sha.test(asset ?? '') && await readHostedStaticCheckpoint(control, asset, key);
    const draft = checkpoint?.draft;
    if (draft?.refresh.kind !== 'discovery' || draft.predecessor !== active.workerVersion || draft.oldAssets !== active.assetSha256 ||
        draft.routingVersion !== routingVersion || draft.generation !== binding('PUBLIC_CATALOGUE_GENERATION') ||
        clock() < draft.from || clock() >= draft.until || draft.refresh.release.assetSha256 !== asset) {
      return { outcome: 'discovery-awaits-stable-incumbent' };
    }
    recovery = { draft, uploaded };
  }
  const recoveryRunId = recovery?.draft.refresh.source.runId;
  if (recovery) assert.ok(recoveryRunId, 'Inactive discovery upload is missing its source receipt ID');
  const proposals = await recentProposals(source, recoveryRunId);
  let qualifiedOperator;
  if (proposals.some(proposal => proposal.proof.record?.rawg_id === null) && sha.test(igdbOperatorSha256 ?? '')) {
    const actual = await source.begin('read only', async tx => {
      await tx.unsafe("SET LOCAL lock_timeout='250ms'; SET LOCAL statement_timeout='1500ms'; SET LOCAL transaction_timeout='4500ms'").simple();
      return readIgdbDiscoveryOperator(tx);
    });
    if (actual === igdbOperatorSha256) qualifiedOperator = actual;
  }
  const qualified = qualifiedOperator ? proposals : proposals.filter(proposal => proposal.proof.record?.rawg_id !== null);
  if (!qualified.length && proposals.length && !qualifiedOperator) {
    return { outcome: 'discovery-deferred', proposalsChecked: proposals.length, reasons: { 'igdb-operator-unqualified': proposals.length } };
  }
  const discovered = selectDiscoveryIdentity(qualified, clock(), recoveryRunId);
  if (discovered.outcome) return discovered;
  const state = await ledger.publicationState();
  const prior = await readHostedStaticCheckpoint(control, active.assetSha256, key);
  if (!prior || active.expiresAt - clock() < 15 * 60_000) {
    return { outcome: 'discovery-awaits-stable-incumbent' };
  }
  assert.ok(state.epoch === active.epoch && state.pending === 0 && !state.denied.includes(discovered.game.id),
    'The new discovery identity does not have a stable incumbent certificate');
  const usage = await quota();
  assert.ok(usage?.plan === 'free' && usage.scope === 'account', 'Discovery requires account-wide free-tier metering');
  await verifyActive(active);
  if (recovery) {
    const { draft, uploaded } = recovery;
    const { plan, release, paths, documents, source: seal } = draft.refresh;
    assert.ok(plan.generation === draft.generation && seal.runId === discovered.runId && seal.gameId === discovered.game.id &&
      seal.proposalDigest === discovered.proposalDigest && seal.controlsSha256 === controlsSha256 && seal.provider === discovered.provider &&
      seal.operatorSha256 === (discovered.provider ? qualifiedOperator : undefined),
    'Inactive discovery upload lacks its original current source receipt');
    const actual = await readUploadedModule(config, latest, readToken, send);
    assert.equal(hash(actual), draft.bundleSha256, 'Inactive discovery Worker differs from its signed draft');
    const from = clock();
    const candidate = discoveryPublicationCandidate({ prepared: { plan, release, paths, documents },
      staged: { successor: { workerVersion: latest, workerContentEtag: uploaded.resources?.script?.etag } },
      active, source: seal, current, from, until: Math.min(active.expiresAt - 60_000, draft.until, from + 30 * 60_000) });
    assert.equal(await cloud.readLatestVersion(), latest, 'Another Worker version arrived during discovery recovery');
    if (!apply) return { outcome: 'discovery-release-verified', generation: plan.generation, routes: paths.length, recovered: true };
    return { candidate, outcome: 'discovery-candidate-prepared', transferred: 0, recovered: true };
  }
  const studio = developerSlug(discovered.game.developer);
  const developer = await catalogue.prepare(`SELECT g.id,g.detail FROM facet f JOIN game g ON g.id=f.game_id
    WHERE f.kind='developer' AND f.key=? ORDER BY f.rank LIMIT 500`).bind(studio).all();
  assert.ok(developer.results.length < 500, 'Developer document exceeds its admitted cohort');
  const games = [discovered.game, ...developer.results.filter(row => !state.denied.includes(row.id)).map(row => JSON.parse(row.detail))];
  const ranks = await catalogue.prepare(`SELECT (SELECT coalesce(max(rank),0) FROM game) AS highRank,
    (SELECT coalesce(max(ordinal),0) FROM search_source) AS highOrdinal`).bind().first();
  const indexes = planDiscoveryIndexes(discovered.game, ranks.highRank, ranks.highOrdinal);
  const dir = mkdtempSync(join(tmpdir(), 'verdict-catalogue-render-'));
  const input = join(dir, 'input.json');
  writeFileSync(input, JSON.stringify({ games, gameSlugs: [discovered.game.slug], developerSlugs: [studio] }), { flag: 'wx' });
  const rendered = renderCatalogueDocuments(input, join(dir, 'next'), browser);
  const [sitemap, response] = await Promise.all([readSitemap(active.generation, send),
    send(`https://api.cloudflare.com/client/v4/accounts/${config.accountId}/workers/scripts/${config.workerName}/content/v2`,
      { redirect: 'manual', signal: AbortSignal.timeout(10_000), headers: { Authorization: `Bearer ${readToken}` } })]);
  assert.ok(response.ok, 'The accepted routing bundle could not be read');
  const contents = await readBoundedMultipart(response);
  const worker = contents.get('scoped-expiry-worker.js');
  assert.ok(worker instanceof Blob, 'The accepted Worker is missing its reviewed module');
  const from = clock();
  const sourceSeal = { runId: discovered.runId, gameId: discovered.game.id, proposalDigest: discovered.proposalDigest,
    controlsSha256, projectRef: current.source.projectRef, sealedAt: from, ...(discovered.provider &&
      { provider: discovered.provider, operatorSha256: qualifiedOperator }) };
  const prepared = prepareDiscoveryRelease({ active, source: sourceSeal, indexes, prior, rendered, sitemap,
    bundle: await worker.text(), state, now: from });
  if (!apply) return { outcome: 'discovery-release-verified', generation: prepared.plan.generation,
    routes: prepared.paths.length, assets: Object.keys(prepared.hashes).length };
  await verifyActive(active);
  prepared.checkpoint.draft = { generation: prepared.plan.generation, predecessor: active.workerVersion, oldAssets: active.assetSha256,
    routingVersion, from, until: from + recoveryWindow, bundleSha256: hash(prepared.bundle),
    refresh: { kind: 'discovery', plan: prepared.plan, release: prepared.release,
      paths: prepared.paths, documents: prepared.documents, source: sourceSeal } };
  await retainHostedStaticCheckpoint(control, prepared.checkpoint, prepared.release.assetSha256, active.assetSha256, key, hold, clock);
  const staged = await stageDiscoveryRelease(prepared, { config, cloud, writeToken, active, deadline: from + 90_000 });
  const candidate = discoveryPublicationCandidate({ prepared, staged, active, source: sourceSeal, current, from,
    until: Math.min(active.expiresAt - 60_000, from + 30 * 60_000) });
  return { candidate, outcome: 'discovery-candidate-prepared', transferred: staged.uploaded };
}
