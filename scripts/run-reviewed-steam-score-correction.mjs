import assert from 'node:assert/strict';
import { createHash, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { applySteamScoreCorrectionBatch, readSteamScoreWritePlan } from './lib/steam-score-correction-queue.mjs';
import { openHostedPublication, publicationSignature } from '../ops/catalogue/publication/hosted-publication.mjs';
import { createPublicationD1, verifyStagedWorker } from '../ops/catalogue/publication/hosted-publication-adapters.mjs';
import { createScopedRenewalCloudflare } from '../ops/catalogue/publication/renew-scoped-publication.mjs';
import { migrationDigest } from '../ops/catalogue/publication/reconcile-current-data.mjs';
import { verifySteamPublicationIncumbent, verifySteamRecoveryPair } from '../ops/catalogue/publication/steam-score-publication.mjs';
import { reviewedSteamReservation } from './lib/guarded-catalogue-write.mjs';

const project = 'vjzsvnaswronkctazarn';
const digest = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function readReviewedSteamRequest(env, now = Date.now()) {
  const mode = env.STEAM_CORRECTION_MODE;
  assert.ok(['plan', 'verify-apply', 'apply'].includes(mode), 'Choose plan, verify-apply or apply');
  const ids = (env.STEAM_CORRECTION_IDS ?? '').trim().split(/\s*,\s*/).sort();
  assert.ok(ids.length <= 5 && ids.every(id => uuid.test(id)) && new Set(ids).size === ids.length,
    'Supply one to five distinct catalogue game UUIDs');
  if (mode === 'plan') return { mode, ids };
  const approval = env.STEAM_CORRECTION_APPROVAL ?? '';
  const hash = createHash('sha256').update(approval).digest('hex');
  assert.ok(env.CATALOGUE_SOURCE_MUTATION_GUARD === '1' && hash === env.STEAM_CORRECTION_APPROVAL_SHA256,
    'The exact protected approval and armed source guard are required');
  let verified;
  try { verified = JSON.parse(approval); }
  catch { throw new Error('The protected approval is invalid'); }
  assert.ok(verified?.sourceProject === project && Array.isArray(verified.gameIds)
    && JSON.stringify([...verified.gameIds].sort()) === JSON.stringify(ids)
    && [verified.planSha256, verified.backupSha256, verified.successorSha256, verified.recoverySha256]
      .every(value => typeof value === 'string' && digest.test(value))
    && Date.parse(verified.expiresAt) > now,
  'The approval must bind the live project, exact games, current plan, verified backup and reviewed publication packages');
  return { mode, ids, planSha256: verified.planSha256, approvalSha256: hash,
    ...(mode === 'verify-apply' && { expiresAt: verified.expiresAt }),
    backupSha256: verified.backupSha256, successorSha256: verified.successorSha256, recoverySha256: verified.recoverySha256 };
}

function verifyRecoveryReceipt(receipt, backupSha256, now) {
  const cutoff = Date.parse(receipt.recoveryPoint);
  const restore = Date.parse(receipt.restoredAt);
  const downloaded = Date.parse(receipt.downloadedAt);
  assert.ok(receipt.kind === 'verdict-recovery-verified-v1' && receipt.project === project
    && digest.test(receipt.archiveSha256 ?? '') && receipt.archiveSha256 === backupSha256
    && receipt.downloadedSha256 === receipt.archiveSha256
    && digest.test(receipt.restoreSha256 ?? '') && /^[A-Za-z0-9_-]{10,}$/.test(receipt.driveFileId ?? '')
    && cutoff <= restore && cutoff <= downloaded && Math.max(restore, downloaded) <= now
    && cutoff >= now - 24 * 60 * 60_000,
  'The recovery receipt must record the current isolated restore and an exact offsite download');
}

export function attestSteamRecoveryReceipt(body, expectedDigest, key, now = Date.now()) {
  assert.ok(typeof body === 'string' && Buffer.byteLength(body) <= 2048 &&
    digest.test(expectedDigest ?? '') && createHash('sha256').update(body).digest('hex') === expectedDigest,
  'The exact private verified recovery receipt is required');
  const receipt = JSON.parse(body);
  assert.deepEqual(Object.keys(receipt ?? {}).sort(), ['archiveSha256', 'downloadedAt', 'downloadedSha256',
    'driveFileId', 'kind', 'project', 'recoveryPoint', 'restoreSha256', 'restoredAt'],
  'The offsite recovery verifier must supply only its exact receipt fields');
  verifyRecoveryReceipt(receipt, receipt.archiveSha256, now);
  return { outcome: 'recovery-receipt-attested', receiptSha256: expectedDigest, signature: publicationSignature(body, key) };
}

function verifySignedSteamBackup(envelope, backupSha256, key, now) {
  assert.ok(digest.test(envelope?.signature ?? '') && timingSafeEqual(Buffer.from(envelope.signature, 'hex'),
    Buffer.from(publicationSignature(envelope.body, key), 'hex')), 'The independent recovery receipt signature did not verify');
  verifyRecoveryReceipt(JSON.parse(envelope.body), backupSha256, now);
}

function verifySteamCandidate(envelope, purpose, expectedId, request, key, now) {
  const { id, candidate } = openHostedPublication(envelope ?? {}, key);
  const manifest = candidate.plan?.manifest;
  const correction = manifest?.steamScoreCorrection;
  assert.ok(id === expectedId && candidate.kind === 'generation' && candidate.source?.projectRef === project
    && candidate.until > now && correction?.purpose === purpose && digest.test(request.planSha256 ?? '')
    && correction.planSha256 === request.planSha256 && JSON.stringify(correction.gameIds) === JSON.stringify(request.ids)
    && candidate.plan.generation === candidate.successor.generation
    && candidate.plan.manifestSha256 === candidate.successor.generation && migrationDigest(manifest) === candidate.successor.generation
    && manifest.artifacts?.static === candidate.successor.assetSha256 && manifest.epoch === candidate.successor.epoch,
  'Signed publication evidence must match the exact reviewed Steam batch and its intended purpose');
  return candidate;
}

export function verifyReviewedSteamPackages(request, evidence, key, now = Date.now()) {
  verifySignedSteamBackup(evidence?.backup, request.backupSha256, key, now);
  const successor = verifySteamCandidate(evidence.successor, 'successor', request.successorSha256, request, key, now);
  const recovery = verifySteamCandidate(evidence.recovery, 'recovery', request.recoverySha256, request, key, now);
  verifySteamRecoveryPair(successor, recovery);
  assert.notEqual(recovery.successor.workerVersion, successor.active.workerVersion,
    'Steam recovery requires an independently staged Worker');
  return [successor, recovery];
}

export function attestStagedSteamPackages(mode, input, expectedDigest, ids, key, now = Date.now()) {
  assert.ok(typeof input === 'string' && Buffer.byteLength(input) <= 45_000 &&
    createHash('sha256').update(input).digest('hex') === expectedDigest, 'The exact private staged package intake is required');
  const { backup, successor, recovery } = JSON.parse(input);
  const proof = body => ({ body, signature: publicationSignature(body, key) });
  const successorProof = mode === 'attest-successor' ? proof(successor) : successor;
  const first = JSON.parse(successorProof.body);
  const request = { ids, planSha256: first.plan?.manifest?.steamScoreCorrection?.planSha256,
    backupSha256: JSON.parse(backup.body).archiveSha256, successorSha256: migrationDigest(first) };
  if (mode === 'attest-successor') {
    assert.equal(recovery, undefined, 'Successor attestation precedes recovery staging');
    verifySignedSteamBackup(backup, request.backupSha256, key, now);
    const candidate = verifySteamCandidate(successorProof, 'successor', request.successorSha256, request, key, now);
    return { packages: [candidate], outcome: 'reviewed-steam-successor-attested', intakeSha256: expectedDigest,
      successorSha256: request.successorSha256, successorSignature: successorProof.signature };
  }
  assert.equal(mode, 'attest-packages', 'Unknown Steam package attestation mode');
  request.recoverySha256 = migrationDigest(JSON.parse(recovery));
  const recoveryProof = proof(recovery);
  const packages = verifyReviewedSteamPackages(request, { backup, successor: successorProof, recovery: recoveryProof }, key, now);
  return { packages, outcome: 'reviewed-steam-packages-attested', intakeSha256: expectedDigest,
    successorSha256: request.successorSha256, recoverySha256: request.recoverySha256,
    successorSignature: successorProof.signature, recoverySignature: recoveryProof.signature };
}

async function verifyHostedSteamWorkers(packages, config, readToken) {
  const { accountId, workerName, visibilityDatabaseId } = config;
  assert.ok(readToken && accountId && workerName === 'verdictgames-offline-scoped-preview' && visibilityDatabaseId &&
    config.sourceProjectRef === project, 'Protected Worker readback is unavailable');
  const cloud = createScopedRenewalCloudflare({ accountId, workerName, visibilityDatabaseId,
    workerReadToken: readToken, ledgerReadToken: readToken });
  const control = createPublicationD1({ accountId, databaseId: visibilityDatabaseId, readToken });
  const [latest] = await Promise.all([cloud.readLatestVersion(), verifySteamPublicationIncumbent(cloud, control, packages[0].active),
    ...packages.map(candidate => verifyStagedWorker(cloud, candidate.successor, config))]);
  assert.equal(latest, packages.at(-1).successor.workerVersion, 'The reviewed Steam package upload is no longer latest');
}

export function readSteamSourceConnection(env, mode) {
  assert.ok(['plan', 'verify-apply', 'apply'].includes(mode), 'Choose plan, verify-apply or apply');
  let address, config;
  try {
    address = new URL((mode === 'apply' ? env.STEAM_CORRECTION_SOURCE_URL : env.STEAM_CORRECTION_PLAN_URL) ?? '');
    config = JSON.parse(env.CATALOGUE_PUBLISHER_CONFIG ?? '');
  } catch { throw new Error('The protected Steam source connection is unconfigured'); }
  const role = mode === 'apply' ? 'catalogue_steam_score_operator' : 'catalogue_steam_score_reader';
  const user = decodeURIComponent(address.username);
  const direct = address.hostname === `db.${project}.supabase.co` && user === role;
  const pooled = address.hostname === config.sourceSessionPoolerHost
    && address.hostname.endsWith('.pooler.supabase.com') && user === `${role}.${project}`;
  assert.ok(config.sourceProjectRef === project && (direct || pooled)
    && ['postgres:', 'postgresql:'].includes(address.protocol)
    && (!address.port || address.port === '5432') && address.pathname === '/postgres'
    && !address.hash && address.password && env.CATALOGUE_PUBLISHER_SOURCE_CA
    && [...address.searchParams.keys()].every(key => key === 'sslmode'),
  'Use the dedicated Verdict Games TLS source role for this operation');
  address.search = '';
  return { address, config };
}

async function main(env) {
  if (['attest-successor', 'attest-packages'].includes(env.STEAM_CORRECTION_MODE)) {
    const { ids } = readReviewedSteamRequest({ ...env, STEAM_CORRECTION_MODE: 'plan' });
    const { address, config } = readSteamSourceConnection(env, 'plan');
    const key = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? '', 'base64');
    let receipt;
    try {
      receipt = attestStagedSteamPackages(env.STEAM_CORRECTION_MODE, env.STEAM_CORRECTION_UNSIGNED_PACKAGES,
        env.STEAM_CORRECTION_APPROVAL_SHA256, ids, key);
    } finally { key.fill(0); }
    const { packages, ...signed } = receipt;
    assert.equal(packages[0].plan.manifest.steamScoreCorrection.actorId, env.CATALOGUE_SOURCE_MUTATION_MAINTENANCE_ACTOR,
      'Staged Steam actor differs from the protected source actor');
    await verifyHostedSteamWorkers(packages, config, env.CATALOGUE_PUBLISHER_CF_READ_TOKEN);
    const { default: postgres } = await import('postgres');
    const sql = postgres(address.href, { max: 1, prepare: false, connect_timeout: 4, idle_timeout: 2,
      ssl: { rejectUnauthorized: true, ca: env.CATALOGUE_PUBLISHER_SOURCE_CA },
      connection: { application_name: 'verdict-reviewed-steam-package-proof' } });
    try {
      const plan = await readSteamScoreWritePlan(sql, ids);
      assert.equal(plan.planSha256, packages[0].plan.manifest.steamScoreCorrection.planSha256, 'The current plan differs from the staged package');
      console.log(JSON.stringify(signed));
    } finally { await sql.end({ timeout: 3 }); }
    return;
  }
  if (env.STEAM_CORRECTION_MODE === 'attest-recovery') {
    readReviewedSteamRequest({ ...env, STEAM_CORRECTION_MODE: 'plan' });
    const key = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? '', 'base64');
    try {
      console.log(JSON.stringify(attestSteamRecoveryReceipt(env.STEAM_CORRECTION_VERIFIED_RECOVERY,
        env.STEAM_CORRECTION_APPROVAL_SHA256, key)));
    } finally { key.fill(0); }
    return;
  }
  const request = readReviewedSteamRequest(env);
  const { address, config } = readSteamSourceConnection(env, request.mode);
  let window;
  if (request.mode !== 'plan') {
    const key = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? '', 'base64');
    const evidence = JSON.parse(env.STEAM_CORRECTION_PACKAGE_EVIDENCE ?? '');
    let packages;
    try {
      packages = verifyReviewedSteamPackages(request, evidence, key);
    } finally { key.fill(0); }
    assert.equal(packages[0].plan.manifest.steamScoreCorrection.actorId, env.CATALOGUE_SOURCE_MUTATION_MAINTENANCE_ACTOR,
      'Signed Steam actor differs from the protected source actor');
    const recoveryPoint = Date.parse(JSON.parse(evidence.backup.body).recoveryPoint);
    window = { from: Math.max(...packages.map(candidate => candidate.from)),
      until: Math.min(...packages.map(candidate => candidate.until), recoveryPoint + 24 * 3_600_000) };
    if (request.mode === 'apply') assert.ok(Date.now() >= window.from && Date.now() < window.until,
      'The signed Steam source window is closed');
    await verifyHostedSteamWorkers(packages, config, env.CATALOGUE_PUBLISHER_CF_READ_TOKEN);
  }
  const { default: postgres } = await import('postgres');
  const sql = postgres(address.href, {
    max: 1, prepare: false, connect_timeout: 4, idle_timeout: 2,
    ssl: { rejectUnauthorized: true, ca: env.CATALOGUE_PUBLISHER_SOURCE_CA },
    connection: { application_name: 'verdict-reviewed-steam-correction' },
  });
  try {
    if (request.mode === 'plan') {
      const plan = await readSteamScoreWritePlan(sql, request.ids);
      console.log(JSON.stringify({ outcome: 'plan-read', ...plan }));
      return;
    }
    if (request.mode === 'verify-apply') {
      const plan = await readSteamScoreWritePlan(sql, request.ids);
      assert.equal(plan.planSha256, request.planSha256, 'The live approved Steam plan changed');
      const expiresAt = new Date(Math.min(Date.parse(request.expiresAt), window.until)).toISOString();
      console.log(JSON.stringify({ outcome: 'reviewed-steam-reservation-qualified',
        approval: reviewedSteamReservation(env.CATALOGUE_SOURCE_MUTATION_MAINTENANCE_ACTOR, request.ids,
          request.planSha256, request.approvalSha256, new Date(window.from).toISOString(), expiresAt) }));
      return;
    }
    const receipt = await applySteamScoreCorrectionBatch(sql, request.ids, request.planSha256, undefined, {
      invocation: request.approvalSha256,
      onCommand: commandId => console.log(JSON.stringify({ outcome: 'reservation-requested', commandId })),
    });
    assert.ok(receipt?.kind === 'steam-score-correction' && receipt.planSha256 === request.planSha256
      && Array.isArray(receipt.games)
      && JSON.stringify(receipt.games.map(game => game.id).sort()) === JSON.stringify(request.ids),
    'The protected source receipt differs from the approved Steam batch');
    console.log(JSON.stringify({ outcome: 'source-committed', planSha256: request.planSha256, applied: receipt.games.length }));
  } finally {
    await sql.end({ timeout: 3 });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { await main(process.env); }
  catch {
    console.error('Reviewed Steam correction stopped. Use the protected transition journal to resolve any emitted command ID before retrying.');
    process.exitCode = 1;
  }
}
