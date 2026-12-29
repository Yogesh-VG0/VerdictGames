import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import postgres from 'postgres';
import { anonymousRead, connectionOptions, inventoryFor, recoverySeed, restoreSource, sealSource } from './lib/catalogue-hosted-source.mjs';
import { captureRenewal, stageCapturedRenewal } from './lib/catalogue-renewal.mjs';
import { checkPublicDocuments } from './lib/public-document-pack.mjs';

import { verifyReservation } from '../ops/catalogue/runner/rebuild.mjs';
import { archiveClient, restoreClient } from './lib/catalogue-client-checkpoint.mjs';

const env = process.env;
const meter = { queries: 0, bytes: 0, limit: 1_000_000 };
let sql;
let phase = 'context';
try {
  if (env.GITHUB_REPOSITORY !== 'Yogesh-VG0/VerdictGames' || env.GITHUB_REF !== 'refs/heads/main' ||
      !/^[0-9a-f]{40}$/.test(env.GITHUB_SHA) || !/^[a-f0-9]{64}$/.test(env.SOURCE_KEY)) throw Error();
  const rebuild = existsSync('reservation.json');
  if (rebuild) verifyReservation(env, JSON.parse(readFileSync('reservation.json')));
  const initial = env.BOOTSTRAP === 'true' || rebuild;
  if (!rebuild && initial && (env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || env.GITHUB_ACTOR_ID !== '175027490' ||
      env.GITHUB_RUN_ATTEMPT !== '1')) throw Error();
  phase = 'checkpoint';
  const recovering = existsSync('recovery.enc');
  if (recovering && (existsSync('previous.enc') || initial || env.RENDER === 'true' ||
      env.PRIVATE_STAGE === 'true' || env.REHEARSE === 'true')) throw Error();
  const prior = recovering ? recoverySeed(readFileSync('recovery.enc'), env.SOURCE_KEY) :
    existsSync('previous.enc') ? restoreSource(readFileSync('previous.enc'), env.SOURCE_KEY) : null;
  if (initial === !!prior) throw Error();
  if (initial) meter.limit = 39_000_000;
  phase = 'source-binding';
  const { sourceProjectRef } = JSON.parse(env.PROJECT_CONFIG);
  sql = postgres(connectionOptions(env.SOURCE_URL, sourceProjectRef, env.SOURCE_CA));
  const renderer = createHash('sha256').update(env.GITHUB_SHA).digest('hex');
  phase = 'anonymous-source';
  const plan = await anonymousRead(sql, meter, async tx => {
    phase = 'membership';
    const inventory = await inventoryFor(tx, prior?.baseline);
    phase = 'capture';
    return captureRenewal(tx, { inventory, renderer, baseline: prior?.baseline, pinnedDigest: prior?.pinnedDigest });
  });
  let staged, single;
  let client = prior?.client;
  if (env.RENDER === 'true') {
    phase = 'browser-identity';
    const { browserSettings, createRenderer } = await import('../ops/catalogue/runner/render.mjs');
    const { withdrawnCatalogueFallback } = await import('../src/lib/catalogue-withdrawal-fallback.ts');
    const { buildSync } = (await import('node:module')).createRequire(
      new URL('../ops/catalogue/runner/package.json', import.meta.url))('esbuild');
    const browser = browserSettings(sourceProjectRef, env.BROWSER_ANON);
    const render = createRenderer({ directory: env.RUNNER_TEMP + '/catalogue', head: env.GITHUB_SHA, renderer, browser });
    phase = 'client-restore';
    const previous = client ? restoreClient(client, 'previous-client') : undefined;
    phase = 'render';
    staged = await stageCapturedRenewal('delivery', plan, {
      previous,
      render: async inputs => {
        const result = await render(inputs);
        phase = 'pack';
        return result;
      },
      bundle: buildSync,
      withdrawn: path => !!withdrawnCatalogueFallback(path),
      transaction: job => {
        phase = 'freshness';
        return anonymousRead(sql, meter, job);
      },
    });
    if (staged.receipt.active || staged.receipt.expires <= Date.now() + 3 * 3600000) throw Error();
    phase = 'atomic-assets';
    const { singleSlotDelivery } = await import('./lib/catalogue-single-slot.mjs');
    const { catalogueDeliveryDigest } = await import('./lib/catalogue-schedule.mjs');
    const { inspectTrial } = await import('./lib/catalogue-preview.mjs');
    const { graphs, paths, deployment } = inspectTrial(staged.current, previous);
    if (env.RUN_PRIVATE === 'true') {
      const { retainedTrialPlan } = await import('./lib/catalogue-trial-routes.mjs');
      const trial = retainedTrialPlan(paths, deployment, graphs[1]?.deployment, staged.pickerPaths);
      console.log(JSON.stringify({...trial,pathDigest:staged.current.checked.pathDigest}));
    }
    if (env.SERVICE_RUN === 'true') {
      // Only the current graph may hydrate a new document. Keep this manifest
      // local to the runner, outside both the upload and checkpoint artifacts.
      writeFileSync('service-client.json', graphs[0].manifest, {flag:'wx', mode:0o600});
    }
    single = singleSlotDelivery('delivery', catalogueDeliveryDigest('delivery'), graphs, buildSync, env.REHEARSE === 'true', env.SERVICE_RUN === 'true');
    if (env.SERVICE_RUN === 'true' && ['stage-v1','paired-v1'].includes(env.RETAINED_ORIGIN)) {
      writeFileSync('retained-input.json',JSON.stringify({packs:staged.retainedPacks,
        inventory:env.RETAINED_PACKS==='inventory-v1' ? staged.inventoryPacks : undefined,
        graphs:graphs.map(({sha256,manifest})=>({sha256,manifest:manifest.toString('base64')}))}),
      {flag:'wx',mode:0o600});
    }
    // Only an uploaded, independently read-back private version can become
    // the prior private client. Restore selects successful jobs exclusively.
    // An inspection upload must not detach a retained pointer from its
    // authenticated client. Only a committed renewal may rotate that pair.
    if (env.PRIVATE_STAGE === 'true' && (!prior?.service || env.SERVICE_RUN === 'true')) {
      client = archiveClient(staged.current);
    }
  } else {
    phase = 'freshness';
    await anonymousRead(sql, meter, tx => checkPublicDocuments(tx, plan.scope, plan.stamp));
  }
  phase = 'persistence';
  const trials = prior?.trials ?? [];
  if (env.SERVICE_RUN === 'true') {
    if (env.RUN_PRIVATE !== 'true' || trials.length !== 2 || !single || !client ||
        env.REHEARSE !== 'true' || env.SERVICE_POLICY !== 'isolated-v1') throw Error();
  } else if (env.RUN_PRIVATE === 'true') {
    if (!single || !client || trials.length >= 2 || env.REHEARSE !== 'true') throw Error();
    // This checkpoint can only leave the runner after both remote documents
    // and the closed rollback have been verified, in a successful main job.
    trials.push({ capturedAt: plan.capturedAt, generation: single.generation,
      run: env.GITHUB_RUN_ID, reused: plan.reused, total: plan.baseline.rows.length });
  }
  const uploadCheck = env.REHEARSE === 'true' ? {
    run: env.GITHUB_RUN_ID, commit: env.GITHUB_SHA, generation: single.generation,
    stamp: plan.stamp, queries: meter.queries, bytes: meter.bytes,
  } : undefined;
  const bytes = sealSource({ service: prior?.service, uploadCheck, baseline: plan.baseline, pinnedDigest: plan.baselineDigest, client, trials }, env.SOURCE_KEY);
  const saved = restoreSource(bytes, env.SOURCE_KEY);
  if (saved.pinnedDigest !== plan.baselineDigest) throw Error();
  writeFileSync('source.enc', bytes, { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ status: staged ? 'verified-private-render' : 'verified-source-only', activation: false,
    recovering, rebuild, single, worker: staged?.receipt.worker, assets: staged?.receipt.client.files, expires: staged?.receipt.expires,
    capturedAt: plan.capturedAt, games: plan.games.length, developers: Object.keys(plan.members).length,
    reused: plan.reused, readBytes: meter.bytes, queries: meter.queries, encryptedBytes: bytes.length }));
} catch (error) {
  const code = /^(?:[0-9A-Z]{5}|ECONNREFUSED|ENETUNREACH|CONNECT_TIMEOUT|ENOTFOUND|SELF_SIGNED_CERT_IN_CHAIN)$/.test(error?.code)
    ? error.code : 'refused';
  console.error('Source check stopped', phase, code, meter.queries, meter.bytes);
  process.exitCode = 1;
} finally {
  if (sql) await sql.end({ timeout: 2 });
}
