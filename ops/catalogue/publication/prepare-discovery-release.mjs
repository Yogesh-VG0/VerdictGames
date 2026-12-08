import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { developerSlug } from '../database/catalogue-d1.mjs';
import { extendCatalogueSitemap, extendScopedDocuments } from './extend-scoped-documents.mjs';
import { migrationDigest } from './reconcile-current-data.mjs';
import { validPublicationAssetPath } from './plan-catalogue-generation.mjs';
import { stageHostedGeneration } from './stage-hosted-generation.mjs';

const sha = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export function prepareDiscoveryRelease({ active, source, indexes, prior, rendered, sitemap, bundle, state, now = Date.now() }) {
  const [id, slug] = indexes.game;
  const record = JSON.parse(indexes.game[8]);
  const gamePath = 'game/' + slug;
  const studioPath = 'developers/' + developerSlug(record.developer);
  const sitemapPath = 'sitemap-catalogue.xml';
  assert.ok(uuid.test(source.runId) && id === source.gameId && record.id === id && record.slug === slug &&
    sha.test(source.proposalDigest) && sha.test(source.controlsSha256) && source.controlsSha256 === active.sourceControlsSha256 &&
    state.epoch === active.epoch && state.pending === 0 && !state.denied.includes(id) &&
    now < active.expiresAt && migrationDigest(prior.hashes) === active.assetSha256 &&
    digest(sitemap) === active.sitemapSha256 && prior.hashes[sitemapPath] === active.sitemapSha256,
  'Discovery is outside its accepted incumbent and withdrawal scope');
  assert.deepEqual([...rendered.routes].sort(), [gamePath, studioPath].sort(), 'Rendered routes do not match the reserved identity');
  assert.ok(!Object.hasOwn(prior.hashes, gamePath + '.html'), 'The new canonical game route is already assigned');

  const bytes = new Map();
  const hashes = { ...prior.hashes };
  const packageManifest = { ...prior.manifest };
  const byHash = new Map();
  function add(name, payload, expected = digest(payload)) {
    assert.ok(validPublicationAssetPath(name) && digest(payload) === expected && payload.length <= 2 * 1024 * 1024 &&
      (!name.startsWith('_next/static/') || !Object.hasOwn(hashes, name) || hashes[name] === expected),
    'Discovery attempted to change an incumbent runtime or unsigned document');
    const extension = extname(name);
    const hash = digest(payload.toString('base64') + extension.slice(1)).slice(0, 32);
    bytes.set(name, payload);
    byHash.set(hash, { name, extension, size: payload.length });
    hashes[name] = expected;
    packageManifest['/' + name] = { hash, size: payload.length };
  }
  for (const [name, fingerprint] of Object.entries(rendered.hashes)) {
    assert.ok(validPublicationAssetPath(name) && sha.test(fingerprint) &&
      (name.startsWith('_next/static/') || rendered.routes.some(path => name === path + '.html')),
    'The bounded renderer returned an unexpected asset');
    add(name, readFileSync(join(rendered.out, name)), fingerprint);
  }
  const paths = rendered.routes.map(route => '/' + route);
  const updatedSitemap = Buffer.from(extendCatalogueSitemap(sitemap.toString('utf8'), paths));
  add(sitemapPath, updatedSitemap);
  const d1 = indexes.digest;
  const staticSha256 = migrationDigest(hashes);
  const sourceDigest = migrationDigest({ previous: active.projectionSha256, discovery: source, indexes: d1 });
  const discovery = { runId: source.runId, gameId: id, slug, sourceDigest, proposalDigest: source.proposalDigest, indexes,
    ...(source.provider && { provider: source.provider, operatorSha256: source.operatorSha256 }) };
  const manifest = { sourceDigest, epoch: state.epoch, expiresAt: active.expiresAt,
    tombstonesSha256: migrationDigest([...state.denied].sort()),
    artifacts: { d1, static: staticSha256, vercel: migrationDigest(active.routingVersion) }, discovery };
  const generation = migrationDigest(manifest);
  const { bundle: compiled, added } = extendScopedDocuments(bundle, active.generation, generation,
    paths, Object.keys(rendered.hashes).filter(name => name.startsWith('_next/static/')).map(name => '/' + name));
  assert.ok(added.includes('/' + gamePath) && bytes.has(gamePath + '.html') && bytes.has(studioPath + '.html') &&
    Object.keys(hashes).length <= 20_000, 'Discovery release is missing a page or exceeds asset quota');
  return {
    plan: { expectedActive: active.generation, generation, manifestSha256: generation, manifest,
      upload: [...bytes.keys()].sort(), omitted: [] },
    release: { ...active, generation, projectionSha256: sourceDigest, assetSha256: staticSha256, sitemapSha256: digest(updatedSitemap) },
    hashes, checkpoint: { hashes, manifest: packageManifest }, bundle: compiled,
    retainedPackage: { manifest: packageManifest, byHash, bytesFor: name => bytes.get(name) },
    paths, documents: Object.fromEntries(paths.map(path => [path, hashes[path.slice(1) + '.html']])),
  };
}

export async function stageDiscoveryRelease(prepared, { config, cloud, writeToken, active, deadline }) {
  return stageHostedGeneration({ config, cloud, writeToken, active, release: prepared.release, hashes: prepared.hashes,
    bundle: prepared.bundle, bundleSha256: digest(prepared.bundle), retainedPackage: prepared.retainedPackage, deadline });
}

export function discoveryPublicationCandidate({ prepared, staged, active, source, current, from, until }) {
  const { plan, release, paths, documents } = prepared;
  const successor = { ...release, ...staged.successor };
  assert.ok(successor.generation === plan.generation && successor.sitemapSha256 === release.sitemapSha256 &&
    successor.sourceControlsSha256 === source.controlsSha256 && plan.expectedActive === active.generation &&
    from <= Date.now() && until > from && until < successor.expiresAt && source.sealedAt <= from &&
    current.source.projectRef === source.projectRef && current.denied.every(path => uuid.test(path)),
  'Discovery candidate differs from the staged release and scoped source');
  return { kind: 'generation', plan, active, successor, from, until, denied: current.denied,
    source: { kind: 'frozen-projection', complete: true, projectRef: source.projectRef,
      sealedAt: source.sealedAt, controlsSha256: source.controlsSha256, projectionSha256: successor.projectionSha256 },
    canaries: { visible: paths, denied: current.canaries.denied, changedDocuments: documents, runtime: true } };
}

export function verifyDiscoveryPlan(candidate) {
  const { manifest } = candidate.plan;
  const { discovery, artifacts } = manifest;
  const index = discovery?.indexes;
  const { successor } = candidate;
  assert.ok(uuid.test(discovery?.runId ?? '') && uuid.test(discovery?.gameId ?? '') && sha.test(discovery?.proposalDigest ?? '') &&
    (discovery.provider === undefined || discovery.provider === 'igdb' && sha.test(discovery.operatorSha256 ?? '')) &&
    discovery.sourceDigest === successor.projectionSha256 && index?.digest === artifacts.d1 && index.game[0] === discovery.gameId &&
    index.game[1] === discovery.slug && candidate.canaries.visible.includes('/game/' + discovery.slug) &&
    !candidate.denied.includes(discovery.gameId), 'The discovery plan is outside its signed identity and public routes');
  return discovery;
}

export async function readIgdbDiscoveryOperator(tx) {
  const [row] = await tx`SELECT pg_get_functiondef(p.oid) AS definition,pg_get_userbyid(p.proowner) AS owner,
    p.prosecdef AS restricted,p.proconfig AS settings,p.proacl::text AS grants,
    has_function_privilege('postgres',p.oid,'EXECUTE') AS operator,
    has_function_privilege('anon',p.oid,'EXECUTE') OR has_function_privilege('authenticated',p.oid,'EXECUTE')
      OR has_function_privilege('service_role',p.oid,'EXECUTE') AS api
    FROM pg_proc p WHERE p.oid=to_regprocedure('catalogue_mutation.materialize_igdb_discovery_identity(uuid,uuid,text)')`;
  return row?.owner === 'catalogue_discovery_materializer' && row.restricted && row.operator && !row.api
    ? migrationDigest(row) : null;
}

export async function materializeDiscoverySource(sql, candidate) {
  const discovery = verifyDiscoveryPlan(candidate);
  return sql.begin(async tx => {
    await tx.unsafe("SET LOCAL lock_timeout='250ms'; SET LOCAL statement_timeout='1500ms'; SET LOCAL transaction_timeout='4500ms'").simple();
    if (discovery.provider === 'igdb') {
      assert.equal(await readIgdbDiscoveryOperator(tx), discovery.operatorSha256, 'The IGDB discovery operator changed before source staging');
    }
    const [proof] = discovery.provider === 'igdb'
      ? await tx`SELECT catalogue_mutation.materialize_igdb_discovery_identity(${discovery.runId}::uuid,
        ${discovery.gameId}::uuid, ${candidate.successor.generation}) AS receipt`
      : await tx`SELECT catalogue_mutation.materialize_discovery_identity(${discovery.runId}::uuid,
        ${discovery.gameId}::uuid, ${candidate.successor.generation}) AS receipt`;
    const receipt = proof?.receipt;
    assert.ok(receipt?.run_id === discovery.runId && receipt.game_id === discovery.gameId && receipt.slug === discovery.slug &&
      receipt.proposal_digest === discovery.proposalDigest && receipt.generation === candidate.successor.generation,
    'The private source identity differs from the signed proposal');
    return receipt;
  });
}

export async function acceptDiscoverySource(sql, candidate) {
  const discovery = verifyDiscoveryPlan(candidate);
  return sql.begin(async tx => {
    await tx.unsafe("SET LOCAL lock_timeout='250ms'; SET LOCAL statement_timeout='1500ms'; SET LOCAL transaction_timeout='4500ms'").simple();
    const [proof] = await tx`SELECT catalogue_mutation.accept_discovery_identity(${discovery.runId}::uuid,
      ${discovery.gameId}::uuid, ${candidate.successor.generation}) AS accepted`;
    assert.equal(proof?.accepted, true, 'The exact source identity was not released');
  });
}
