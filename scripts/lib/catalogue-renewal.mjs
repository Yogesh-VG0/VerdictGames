import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { catalogueRevision, visibilityExclusions } from '../../src/lib/catalogue-revision.mjs';
import { packStudios } from '../../src/lib/services/studio-contract.mjs';
import { checkPublicDocuments, refreshPublicDocuments } from './public-document-pack.mjs';
import { completeStudioRoutes } from './complete-studio-routes.mjs';
import { compileCatalogueBuild } from './catalogue-build.mjs';
import { stageCatalogueDelivery } from './catalogue-delivery.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = value => hash(JSON.stringify(value));
const ttl = 21600000;

// The inventory is an independent admission decision, including live-only games.
// Bind the full anonymous projection before deriving any subset of hub routes.
export async function captureRenewal(tx, { inventory, renderer, baseline, pinnedDigest }) {
  if (typeof renderer !== 'string' || !/^[0-9a-f]{64}$/.test(renderer)) throw Error('Missing renderer digest');
  const scope = { inventory: inventory.map(({ id, slug }) => ({ id, slug })), revision: visibilityExclusions };
  const snapshot = await refreshPublicDocuments(tx, scope, baseline, pinnedDigest);
  const { data, manifest, fingerprint, stamp, liveSlugs } = snapshot;
  const capturedAt = Math.floor(stamp.started / 1000);
  const now = Date.now();
  if (capturedAt > now || capturedAt + ttl <= now) throw Error('Invalid capture time');
  const rows = snapshot.baseline.rows.map(r => r.item);
  const { studios, members } = completeStudioRoutes(rows, scope.inventory);
  const studio = packStudios({ ...scope, records: rows, studios });
  const live = new Set(liveSlugs);
  const games = scope.inventory.filter(row => !live.has(row.slug));
  const source = digest([catalogueRevision, renderer, stamp, fingerprint, studio.fingerprint]);
  const deployment = 'vgcat-' + source.slice(0, 32);
  const input = { data, manifest, fingerprint, studio, deployment };
  return { input, scope, games, members, stamp, source, capturedAt, renderer,
    baseline: snapshot.baseline, baselineDigest: snapshot.baselineDigest, reused: snapshot.reused };
}

// A render runs outside both transactions. Only the callback receives the sealed
// inputs. Return a disabled directory after an independent anonymous readback.
// This cannot activate the Worker or replace a live or rollback directory.
export async function stageRenewal(out, { transaction, render, bundle, withdrawn, previous, minimumRemainingMs, ...options }) {
  if (existsSync(out)) throw Error('Release already exists');
  const plan = await transaction(tx => captureRenewal(tx, options));
  return stageCapturedRenewal(out, plan, { transaction, render, bundle, withdrawn, previous, minimumRemainingMs, ...options });
}

// The runner retains the same captured plan across the isolated render. The
// independent readback below remains mandatory even when inputs were reused.
export async function stageCapturedRenewal(out, plan, { transaction, render, bundle, withdrawn, previous, minimumRemainingMs, ...options }) {
  if (existsSync(out)) throw Error('Release already exists');
  const { scope, games, members, input, source, stamp, capturedAt } = plan;
  const { deployment } = input;
  const admitted = [...games.map(row => '/game/' + row.slug), ...Object.keys(members).map(k => '/developers/' + k)].sort();
  if (admitted.some(path => withdrawn(path))) throw Error('Withdrawn route before render');
  if (previous && previous.release.capturedAt >= capturedAt) throw Error('Non-advancing renewal');
  // A scheduler may probe before expiry. Leave the existing deadline alone
  // when both the inputs and the exact prior build identity still match.
  if (minimumRemainingMs !== undefined) {
    if (!Number.isSafeInteger(minimumRemainingMs) || minimumRemainingMs <= 0 || minimumRemainingMs >= ttl)
      throw Error('Invalid renewal margin');
    if (previous && plan.reused === scope.inventory.length) {
      const prior = previous.release;
      const priorSource = digest([catalogueRevision, plan.renderer,
        { started: options.baseline.started, digest: stamp.digest }, input.fingerprint, input.studio.fingerprint]);
      if (prior.source === priorSource && prior.deployment === 'vgcat-' + priorSource.slice(0, 32) &&
          prior.capturedAt === Math.floor(options.baseline.started / 1000) &&
          prior.expires === prior.capturedAt + ttl && prior.expires - Date.now() > minimumRemainingMs &&
          digest([...previous.paths].sort()) === digest(admitted)) {
        return { skipped: true, generation: prior.generation, expires: prior.expires, reused: plan.reused };
      }
    }
  }
  const inputDigests = [input.data, input.manifest, input.studio.data].map(hash);
  const rendered = await render({ ...input, studio: { ...input.studio } });
  if (rendered.renderer !== plan.renderer ||
      digest([input.data, input.manifest, input.studio.data].map(hash)) !== digest(inputDigests))
    throw Error('Renderer or sealed input changed');
  const { nextDir, root, manifest, inspectedPaths, security } = rendered;
  const rows = plan.baseline.rows.map(r => r.item);
  const documents = new Map(rows.map(row => [row.slug, row]));
  const compiled = await compileCatalogueBuild({
    nextDir, inventory: games, members, documents: { read: slug => documents.get(slug) },
    inspectedPaths, revision: catalogueRevision, capturedAt, deployment, inputDigests,
    staticCount: JSON.parse(manifest.toString('utf8')).length, withdrawn,
  });
  const { generation, index, assets } = compiled;
  const paths = Object.keys(index);
  const current = { root, manifest, paths,
    checked: { deployment, digest: source, client: hash(manifest), routes: paths.length, pathDigest: digest(paths) },
    release: { deployment, active: false, generation, capturedAt, expires: capturedAt + ttl, source, files: paths.length },
  };
  const temp = mkdtempSync(join(dirname(out), '.renewal-'));
  try {
    const dir = join(temp, 'candidate');
    const receipt = stageCatalogueDelivery(dir, { current, previous, index, assets, security, bundle,
      studioSource: { rows, inventory: scope.inventory } });
    await transaction(tx => checkPublicDocuments(tx, scope, stamp));
    if (Date.now() >= receipt.expires || paths.some(path => withdrawn(path)) || existsSync(out))
      throw Error('Release changed before handoff');
    renameSync(dir, out);
    const retainedPacks = [index['/game/portal-2']?.sha, index['/developers/wooden-crow']?.sha];
    const inventoryPacks = [...new Set(paths.map(path => index[path].sha))];
    const pickerPaths = paths.filter(path=>index[path].parts[8]==='picker');
    return { receipt, current, retainedPacks, inventoryPacks, pickerPaths, baseline: plan.baseline, baselineDigest: plan.baselineDigest, reused: plan.reused };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
