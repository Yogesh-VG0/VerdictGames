import assert from 'node:assert/strict';
import { localSteamBridgeFetch, steamMetadataBudget } from "./run-reviewed-steam-score-correction.mjs";
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { attestStagedSteamPackages, attestSteamRecoveryReceipt, readReviewedSteamRequest, readSteamMeteringCandidate, readSteamMeteringIntent, readSteamSourceConnection,
  verifyReviewedSteamPackages } from './run-reviewed-steam-score-correction.mjs';
import { hostedPublicationSchema, publicationSignature } from '../ops/catalogue/publication/hosted-publication.mjs';
import { createPublicationD1 } from '../ops/catalogue/publication/hosted-publication-adapters.mjs';
import { migrationDigest } from '../ops/catalogue/publication/reconcile-current-data.mjs';
import { deriveSteamRecoveryInput, expiredSteamUploadPredecessor, rebindSteamPublicationPair,
  verifySteamPublicationIncumbent } from '../ops/catalogue/publication/steam-score-publication.mjs';

const id = '44913bb1-2cb1-4629-8bc9-7c0bbceca498';
const actorId = '20179d89-e464-4406-81db-9c244379a507';
const valid = {
  sourceProject: 'vjzsvnaswronkctazarn',
  gameIds: [id],
  planSha256: 'a'.repeat(64),
  backupSha256: 'b'.repeat(64),
  successorSha256: 'c'.repeat(64),
  recoverySha256: 'd'.repeat(64),
  expiresAt: '2026-12-08T00:30:00Z',
};
const now = Date.parse('2026-12-08T00:00:00Z');

function apply(overrides = {}) {
  const bytes = JSON.stringify({ ...valid, ...overrides });
  return {
    STEAM_CORRECTION_MODE: 'apply',
    STEAM_CORRECTION_IDS: id,
    CATALOGUE_SOURCE_MUTATION_GUARD: '1',
    STEAM_CORRECTION_APPROVAL: bytes,
    STEAM_CORRECTION_APPROVAL_SHA256: createHash('sha256').update(bytes).digest('hex'),
  };
}

test('plan accepts only exact unique UUIDs without arming writes', () => {
  assert.deepEqual(readReviewedSteamRequest({ STEAM_CORRECTION_MODE: 'plan', STEAM_CORRECTION_IDS: id }), { mode: 'plan', ids: [id] });
  assert.throws(() => readReviewedSteamRequest({ STEAM_CORRECTION_MODE: 'plan', STEAM_CORRECTION_IDS: `${id},${id}` }), /distinct/);
});

test('the hosted planner and operator reject owner and cross-mode credentials', () => {
  const project = 'vjzsvnaswronkctazarn';
  const sourceSessionPoolerHost = 'fixture.pooler.supabase.com';
  const base = {
    CATALOGUE_PUBLISHER_CONFIG: JSON.stringify({ sourceProjectRef: project, sourceSessionPoolerHost }),
    CATALOGUE_PUBLISHER_SOURCE_CA: 'fixture-ca',
    STEAM_CORRECTION_PLAN_URL: `postgres://catalogue_steam_score_reader:fixture@db.${project}.supabase.co/postgres?sslmode=require`,
    STEAM_CORRECTION_SOURCE_URL: `postgres://catalogue_steam_score_operator.${project}:fixture@${sourceSessionPoolerHost}/postgres`,
  };
  assert.equal(readSteamSourceConnection(base, 'plan').address.username, 'catalogue_steam_score_reader');
  assert.equal(readSteamSourceConnection(base, 'plan').address.search, '');
  assert.equal(readSteamSourceConnection(base, 'apply').address.username, `catalogue_steam_score_operator.${project}`);
  for (const STEAM_CORRECTION_PLAN_URL of [base.STEAM_CORRECTION_SOURCE_URL,
    `postgres://postgres:fixture@db.${project}.supabase.co/postgres`]) {
    assert.throws(() => readSteamSourceConnection({ ...base, STEAM_CORRECTION_PLAN_URL }, 'plan'), /dedicated/);
  }
  assert.throws(() => readSteamSourceConnection({ ...base, STEAM_CORRECTION_SOURCE_URL: base.STEAM_CORRECTION_PLAN_URL }, 'apply'), /dedicated/);
});

test('apply is bound to the protected approval, exact games and three reviewed archive digests', () => {
  const env = apply();
  assert.equal(readReviewedSteamRequest(env, now).planSha256, valid.planSha256);
  assert.throws(() => readReviewedSteamRequest({ ...env, CATALOGUE_SOURCE_MUTATION_GUARD: '' }, now), /armed/);
  assert.throws(() => readReviewedSteamRequest({ ...env, STEAM_CORRECTION_APPROVAL: env.STEAM_CORRECTION_APPROVAL + ' ' }, now), /exact/);
  for (const change of [{ gameIds: [] }, { backupSha256: '' }, { recoverySha256: '' }, { successorSha256: '' },
    { expiresAt: '2026-12-07T23:59:59Z' }, { sourceProject: 'another-project' }]) {
    assert.throws(() => readReviewedSteamRequest(apply(change), now), /must bind/);
  }
});

test('apply requires independently signed recovery evidence and both exact publication packages', () => {
  const key = Buffer.alloc(32, 42);
  const verify = (value) => {
    const body = JSON.stringify(value);
    return { body, signature: publicationSignature(body, key) };
  };
  const buildRelease = (index) => {
    const generation = String(index).repeat(64);
    return { epoch: 0, generation, workerVersion: `00000000-0000-4000-8000-00000000000${index}`,
      assetSha256: generation, sitemapSha256: generation, workerContentEtag: generation,
      projectionSha256: generation, sourceControlsSha256: generation, expiresAt: now + 3600_000,
      routingVersion: 'dpl_fixtureDeployment' };
  };
  const active = buildRelease(1);
  const next = { ...buildRelease(2), epoch: active.epoch + 2 };
  const fallback = { ...next, workerVersion: buildRelease(3).workerVersion,
    workerContentEtag: buildRelease(3).workerContentEtag };
  const packet = (purpose, incumbent, release) => {
    const manifest = { epoch: release.epoch, visibleIdentitySha256: '7'.repeat(64),
      artifacts: { static: release.assetSha256, d1: '8'.repeat(64) },
      steamScoreCorrection: { purpose, actorId, planSha256: valid.planSha256, gameIds: [id] } };
    const generation = migrationDigest(manifest);
    return { kind: 'generation', active: incumbent, successor: { ...release, generation },
      from: now - 60_000, until: now + 600_000,
      source: { projectRef: valid.sourceProject, kind: 'frozen-projection', complete: true }, denied: [], canaries: { denied: ['/game/excluded'] },
      plan: { manifest, generation, manifestSha256: generation, expectedActive: incumbent.generation } };
  };
  const successor = packet('successor', active, next);
  const recovery = packet('recovery', successor.successor, fallback);
  assert.throws(() => expiredSteamUploadPredecessor(successor, recovery, active, now), /still owns/);
  assert.deepEqual(expiredSteamUploadPredecessor(successor, recovery, active, recovery.until), recovery.successor);
  assert.deepEqual(expiredSteamUploadPredecessor(successor, recovery, { ...active, routingVersion: 'dpl_replacement' },
    recovery.until), recovery.successor);
  assert.throws(() => expiredSteamUploadPredecessor(successor, recovery, { ...active, epoch: 2 }, recovery.until),
    /different incumbent/);
  assert.throws(() => expiredSteamUploadPredecessor(successor, { ...recovery, active }, active, recovery.until),
    /predecessor changed/);
  const window = { routingVersion: 'dpl_replacement', from: now + 60_000, until: now + 900_000 };
  const [rebound, reboundRecovery] = rebindSteamPublicationPair(successor, recovery, window);
  assert.equal(rebound.from, window.from);
  assert.equal(reboundRecovery.until, window.until);
  assert.equal(rebound.successor.workerVersion, successor.successor.workerVersion);
  assert.equal(reboundRecovery.successor.workerVersion, recovery.successor.workerVersion);
  assert.equal(rebound.successor.routingVersion, window.routingVersion);
  assert.deepEqual(rebound.plan, successor.plan);
  assert.deepEqual(reboundRecovery.plan, recovery.plan);
  assert.deepEqual(reboundRecovery.active, rebound.successor);
  assert.throws(() => rebindSteamPublicationPair(successor, recovery, { ...window, from: successor.from }), /window is invalid/);
  assert.throws(() => rebindSteamPublicationPair(successor, recovery, { ...window, until: successor.successor.expiresAt }), /window is invalid/);

  const backup = { kind: 'verdict-recovery-verified-v1', project: valid.sourceProject, archiveSha256: valid.backupSha256,
    downloadedSha256: valid.backupSha256, driveFileId: 'fixtureDriveId', restoreSha256: '2'.repeat(64),
    recoveryPoint: '2026-12-07T23:00:00Z', restoredAt: '2026-12-07T23:20:00Z', downloadedAt: '2026-12-07T23:40:00Z' };
  const body = JSON.stringify(backup);
  const receiptDigest = (text) => createHash('sha256').update(text).digest('hex');
  const attestation = attestSteamRecoveryReceipt(body, receiptDigest(body), key, now);
  assert.equal(attestation.signature, verify(backup).signature);
  assert.throws(() => attestSteamRecoveryReceipt(body + ' ', receiptDigest(body), key, now), /exact private/);
  assert.throws(() => attestSteamRecoveryReceipt(body, receiptDigest(body), key, now + 24 * 3_600_000), /current isolated restore/);
  const unrelated = JSON.stringify({ ...backup, active: successor.active });
  assert.throws(() => attestSteamRecoveryReceipt(unrelated, receiptDigest(unrelated), key, now), /exact receipt fields/);
  const evidence = { backup: { body, signature: attestation.signature }, successor: verify(successor), recovery: verify(recovery) };
  const request = { ids: [id], planSha256: valid.planSha256, backupSha256: valid.backupSha256,
    successorSha256: migrationDigest(successor), recoverySha256: migrationDigest(recovery) };
  assert.deepEqual(verifyReviewedSteamPackages(request, evidence, key, now), [successor, recovery]);
  const archived = { successor: evidence.successor };
  assert.deepEqual(readSteamMeteringCandidate(archived, request.successorSha256, [id], key), successor);
  assert.throws(() => readSteamMeteringCandidate(archived, request.successorSha256, [], key), /differs from the signed/);
  assert.throws(() => readSteamMeteringCandidate(archived, request.recoverySha256, [id], key), /differs from the signed/);
  assert.throws(() => readSteamMeteringCandidate(archived, request.successorSha256, [id], Buffer.alloc(32)), /signature/);
  assert.throws(() => verifyReviewedSteamPackages(request, evidence, key, now + 24 * 3_600_000), /current isolated restore/);
  const firstIntake = JSON.stringify({ backup: evidence.backup, successor: evidence.successor.body });
  const first = attestStagedSteamPackages('attest-successor', firstIntake, receiptDigest(firstIntake), [id], key, now);
  assert.equal(first.successorSha256, request.successorSha256);
  assert.equal(first.successorSignature, evidence.successor.signature);
  const unsigned = JSON.stringify({ backup: evidence.backup, successor: evidence.successor, recovery: evidence.recovery.body });
  const signed = attestStagedSteamPackages('attest-packages', unsigned, receiptDigest(unsigned), [id], key, now);
  assert.equal(signed.successorSha256, request.successorSha256);
  assert.equal(signed.successorSignature, evidence.successor.signature);
  assert.equal(signed.recoverySha256, request.recoverySha256);
  assert.equal(signed.recoverySignature, evidence.recovery.signature);
  assert.throws(() => attestStagedSteamPackages('attest-packages', unsigned + ' ', receiptDigest(unsigned), [id], key, now), /exact private/);
  assert.throws(() => attestStagedSteamPackages('attest-packages', unsigned, receiptDigest(unsigned), [], key, now), /exact reviewed Steam batch/);
  assert.throws(() => verifyReviewedSteamPackages(request, {}, key, now), /signature/);
  assert.throws(() => verifyReviewedSteamPackages(request, { ...evidence, backup: verify({ ...backup, downloadedSha256: 'f'.repeat(64) }) },
    key, now), /isolated restore and an exact offsite download/);
  assert.throws(() => verifyReviewedSteamPackages(request, { ...evidence, recovery: evidence.successor }, key, now), /exact reviewed Steam batch/);
  for (const [release, reason] of [
    [{ ...fallback, projectionSha256: 'f'.repeat(64) }, /corrected release/],
    [{ ...fallback, epoch: fallback.epoch + 1 }, /source epoch/],
    [{ ...fallback, workerVersion: active.workerVersion }, /independently staged/],
  ]) {
    const changed = packet('recovery', successor.successor, release);
    assert.throws(() => verifyReviewedSteamPackages({ ...request, recoverySha256: migrationDigest(changed) },
      { ...evidence, recovery: verify(changed) }, key, now), reason);
  }
});

test('derives recovery staging from the corrected successor and refuses changed projection bytes', () => {
  const source = { kind: 'frozen-projection', projectRef: valid.sourceProject };
  const hashes = { 'sitemap-catalogue.xml': '1'.repeat(64), 'game/exact.html': '2'.repeat(64) };
  const d1Receipt = { projectionDigest: '3'.repeat(64) };
  const manifest = { artifacts: { static: migrationDigest(hashes), d1: migrationDigest(d1Receipt) },
    steamScoreCorrection: { purpose: 'successor', actorId, planSha256: valid.planSha256, gameIds: [id], bundleSha256: '4'.repeat(64) } };
  const generation = migrationDigest(manifest);
  const staged = { kind: 'generation', source, denied: [id], from: now, until: now + 60_000,
    plan: { manifest, generation, manifestSha256: generation },
    successor: { generation, epoch: 2, assetSha256: manifest.artifacts.static, sitemapSha256: hashes['sitemap-catalogue.xml'] } };
  const request = { source, hashes, d1Receipt, bundleSha256: manifest.steamScoreCorrection.bundleSha256,
    state: { epoch: 2, denied: [id], pending: 0 } };
  const derived = deriveSteamRecoveryInput(request, staged);
  assert.equal(derived.active, staged.successor);
  assert.equal(derived.plan.expectedActive, generation);
  assert.notEqual(derived.plan.generation, generation);
  assert.deepEqual(derived.plan.manifest.steamScoreCorrection, { ...manifest.steamScoreCorrection, purpose: 'recovery' });
  assert.throws(() => deriveSteamRecoveryInput({ ...request, state: { ...request.state, denied: [] } }, staged), /visibility state/);
  assert.throws(() => deriveSteamRecoveryInput({ ...request, d1Receipt: {} }, staged), /exact inspected/);
  assert.throws(() => deriveSteamRecoveryInput({ ...request, bundleSha256: 'f'.repeat(64) }, staged), /exact inspected/);
});

test('a live Steam publication predecessor still needs the exact acknowledged transition', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  for (const sql of hostedPublicationSchema) db.exec(sql);
  const active = { workerVersion: 'worker-a', generation: '3'.repeat(64), epoch: 1 };
  const cloud = { readDeployment: async () => active.workerVersion, readLedger: async () =>
    ({ generation: active.generation, manifestSha256: active.generation, epoch: active.epoch, pending: 0 }) };
  let boundedPages = 0;
  const control = createPublicationD1({ accountId: 'a'.repeat(32), databaseId: id, readToken: 'read-fixture',
    async send(_url, options) {
      assert.equal(options.headers.Authorization, 'Bearer read-fixture');
      const { sql, params } = JSON.parse(options.body);
      if (sql.includes('AS scanned')) {
        const plan = db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...params);
        assert.ok(plan.some(row => row.detail.includes('USING PRIMARY KEY (predecessor>?)')));
        boundedPages++;
      }
      return Response.json({ success: true, result: [
        { success: true, results: db.prepare(sql).all(...params), meta: { rows_written: 0 } },
      ] });
    },
  });
  const claim = db.prepare(`INSERT INTO hosted_publication_transition
    (predecessor,target,candidate_sha256,claim_utc) VALUES(?,?,?,?)`);
  const claimTime = new Date(now - 1000).toISOString();
  for (let i = 0; i < 36; i++) claim.run(String(i).padStart(2, '0'), 'other-worker', 'old-candidate', claimTime);
  claim.run('worker-old', active.workerVersion, 'old-candidate', claimTime);
  await assert.rejects(verifySteamPublicationIncumbent(cloud, control, active), /acknowledged signed receipt/);
  db.prepare(`UPDATE hosted_publication_transition SET accepted_utc=?, receipt=? WHERE target=?`)
    .run(new Date(now).toISOString(), JSON.stringify({ outcome: 'reconciled',
      generation: active.generation, workerVersion: active.workerVersion }), active.workerVersion);
  await verifySteamPublicationIncumbent(cloud, control, active);
  assert.equal(boundedPages, 4, 'Miss and match each require two bounded pages');
  claim.run(active.workerVersion, 'worker-b', 'new-candidate', claimTime);
  await assert.rejects(verifySteamPublicationIncumbent(cloud, control, active), /acknowledged signed receipt/);
  db.prepare(`INSERT INTO hosted_publication_transition_event
    (predecessor,claim_utc,target,candidate_sha256,event,observed_utc) VALUES(?,?,?,?,'recovered',?)`)
    .run(active.workerVersion, claimTime, 'worker-b', 'new-candidate', new Date(now).toISOString());
  await verifySteamPublicationIncumbent(cloud, control, active);
});

test('read-only Steam metadata has a pre-execution envelope and stops after uncertain metering', () => {
  const usage = { observedAt: new Date().toISOString(), rowsRead: 100 };
  assert.throws(() => steamMetadataBudget({ ...usage, observedAt: 'invalid' }), /budget unavailable/i);
  assert.throws(() => steamMetadataBudget({ ...usage, rowsRead: 2_999_000 }), /budget unavailable/i);
  const budget = steamMetadataBudget(usage);
  assert.throws(() => budget.book(8193), /budget unavailable/i);
  budget.book(64)(4);
  assert.throws(() => budget.book(64)(undefined), /metering/i);
  assert.throws(() => budget.book(1), /budget unavailable/i);
});

test('hosted direct Steam transport admits only the exact guarded maintenance endpoint', async () => {
  const origin = 'https://bridge.example';
  const env = { binding: true };
  const paths = [];
  const send = localSteamBridgeFetch(origin, {
    async fetch(request, received) {
      assert.equal(received, env);
      paths.push(new URL(request.url).pathname);
      return Response.json({ success: true });
    },
  }, env);
  assert.equal((await send(origin + '/internal/source/maintenance-mutation', { method: 'POST' })).status, 200);
  await assert.rejects(send(origin + '/internal/source/game-mutation', { method: 'POST' }), /outside its reviewed endpoint/);
  await assert.rejects(send(origin + '/internal/source/maintenance-mutation?other=1'), /outside its reviewed endpoint/);
  await assert.rejects(send('https://unrelated.example/internal/source/maintenance-mutation'), /outside its reviewed endpoint/);
  assert.deepEqual(paths, ['/internal/source/maintenance-mutation']);
});

test('scheduled serving metering is limited to one exact UTC rollover without accepting a mutation intent', () => {
  const start = '2026-12-14T00:05:00Z';
  const until = '2026-12-14T01:00:00Z';
  const intent = { start, until, candidateSha256: 'c'.repeat(64), gameIds: id };
  const env = { GITHUB_EVENT_NAME: 'schedule', STEAM_CORRECTION_METERING_INTENT: JSON.stringify(intent) };
  assert.equal(readSteamMeteringIntent(env, Date.parse(start) - 1), null);
  assert.deepEqual(readSteamMeteringIntent(env, Date.parse(start)), intent);
  assert.equal(readSteamMeteringIntent(env, Date.parse(until)), null);
  assert.equal(readSteamMeteringIntent(env, Date.parse(start) + 86_400_000), null);
  assert.throws(() => readSteamMeteringIntent({ ...env, STEAM_CORRECTION_METERING_INTENT:
    JSON.stringify({ ...intent, mode: 'apply' }) }, Date.parse(start)), /strictly deep-equal/i);
});
