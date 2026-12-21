import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createWithdrawalLedger } from "../database/withdrawal-ledger.mjs";
import { test } from "node:test";
import { hostedPublicationSchema, openHostedPublication, publicationSignature, runHostedPublication } from "./hosted-publication.mjs";
import { createPublicationD1, createPublicationProjectionReservation, publicationCanaries, publicationSourceAddress, readCertifiedComparison, readPublicationQuota, readPublicationSourceControls, readVercelPublicationToken,
  verifyPublicationRouting, verifyPublicationSource, verifyStagedWorker, waitForPublicationReadback } from "./hosted-publication-adapters.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { createPublicationWriteBudget, publicationWriteBudgetSchema } from "./publication-write-budget.mjs";
import { enqueueHostedPublication, prepareHostedGenerationCandidate, prepareHostedPublicationArtifacts, replacementTrigger } from "./prepare-hosted-publication.mjs";
import { acceptanceAdmissionSchema, admissionSchema, readWindow, reserveLane } from "../edge/read-admission.mjs";
import { nextReviewedPresentation, reviewedPresentationReceipt } from "./reviewed-presentation-queue.mjs";

const instant = Date.parse("2026-12-11T23:00:00Z");

test('the owned presentation queue waits for its window and skips only exact accepted receipts', async t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec(hostedPublicationSchema[1]);
  const db = { prepare: sql => ({ bind: (...args) => ({ first: () => sqlite.prepare(sql).get(...args) }) }) };
  const from = '2026-12-11T22:00:00Z';
  const until = '2026-12-12T00:00:00Z';
  const slugs = ['ghost-of-tsushima', 'valheim'];
  const setting = JSON.stringify({ from, until, slugs });
  assert.equal(await nextReviewedPresentation(db, setting, Date.parse(from) - 1000), null);
  assert.equal(await nextReviewedPresentation(db, setting, Date.parse(until)), null);
  await assert.rejects(nextReviewedPresentation(db, JSON.stringify({ from, until, slugs: ['another-title'] }), instant),
    /exact reviewed presentations/);
  const ghost = { id: '360a5deb-c2e9-4ba6-8c61-b3c47218109c', slug: slugs[0] };
  const candidate = { plan: { manifest: { providerMetadata: { refresh: { kind: 'reviewed-presentation', ...ghost } } } } };
  assert.deepEqual(reviewedPresentationReceipt(candidate), ghost);
  assert.deepEqual({ ...await nextReviewedPresentation(db, setting, instant) }, ghost);
  const insert = sqlite.prepare('INSERT INTO hosted_publication_transition VALUES (?,?,?,?,?,?)');
  insert.run('prior-worker', 'target-worker', 'candidate', from, null, null);
  assert.equal((await nextReviewedPresentation(db, setting, instant)).slug, ghost.slug);
  const acknowledge = sqlite.prepare('UPDATE hosted_publication_transition SET accepted_utc=?,receipt=?');
  acknowledge.run(from, JSON.stringify({ outcome: 'accepted', workerVersion: 'other-worker', reviewedPresentation: ghost }));
  assert.equal((await nextReviewedPresentation(db, setting, instant)).slug, ghost.slug);
  acknowledge.run(from, JSON.stringify({ outcome: 'reconciled', workerVersion: 'target-worker', reviewedPresentation: ghost }));
  assert.equal((await nextReviewedPresentation(db, setting, instant)).slug, slugs[1]);
});

test('projection configuration errors do not include supplied credential values', () => {
  const secret = 'fixture-value-that-must-not-appear';
  const validOrigin = 'https://projection.account.workers.dev';
  const scope = { slug: 'fixture-game', active: 'a'.repeat(64), successor: 'b'.repeat(64) };
  const candidate = 'c'.repeat(64);
  for (const [origin, proof] of [[secret, candidate], [validOrigin, secret]]) {
    assert.throws(() => createPublicationProjectionReservation(origin, proof, candidate, scope), error =>
      error.code === 'ERR_ASSERTION' && !error.message.includes(secret));
  }
});
const denied = ["00000000-0000-4000-8000-000000000012"];
const active = { workerVersion: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa", generation: "a".repeat(64),
  assetSha256: "b".repeat(64), sitemapSha256: "c".repeat(64), projectionSha256: "d".repeat(64),
  sourceControlsSha256: "e".repeat(64), routingVersion: "dpl_fixtureRelease", epoch: 4, expiresAt: instant + 3_600_000 };
const next = { ...active, workerVersion: "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb", workerContentEtag: "f".repeat(64),
  expiresAt: active.expiresAt + 86_400_000 };
const from = instant - 1_000;
const until = instant + 600_000;

test('bounded edge propagation only repeats readback with the unchanged exact certificate', async () => {
  let now = 0;
  let reads = 0;
  const delayed = [];
  const timing = { clock: () => now, pause: async ms => { delayed.push(ms); now += ms; }, deadline: 60_000 };
  const settled = await waitForPublicationReadback({ ...timing, ownsRelease: async () => true,
    read: async () => ++reads === 3 ? 'accepted' : 'settling' });
  assert.equal(settled, true);
  assert.deepEqual(delayed, [4000, 8000]);
  for (const scenario of [
    { result: 'unsafe', stillOwns: true, deadline: 20_000, expectedWaits: 0 },
    { result: 'settling', stillOwns: false, deadline: 20_000, expectedWaits: 1 },
    { result: 'settling', stillOwns: true, deadline: 2000, expectedWaits: 0 },
  ]) {
    now = 0;
    reads = 0;
    delayed.length = 0;
    const result = await waitForPublicationReadback({ ...timing, deadline: scenario.deadline,
      ownsRelease: async () => scenario.stillOwns, read: async () => { reads++; return scenario.result; } });
    assert.equal(result, false);
    assert.equal(reads, 1);
    assert.equal(delayed.length, scenario.expectedWaits);
  }
});

test("comparison preflight accepts the exact non-cacheable lease and both identities", async () => {
  const target = { slug: "age-of-empires-iii-definitive-edition",
    gameId: "7ccd3c11-2d98-482d-a313-09827119f2fc", certificate: "a".repeat(64) };
  const game = { id: target.gameId, slug: target.slug, coverImage: "Steam portrait" };
  const reply = (certificate, game2 = game, cache = "no-store") => async (url, options) => {
    const pathname = new URL(url);
    assert.equal(pathname.origin, "https://www.verdict.games");
    assert.equal(pathname.pathname, "/api/compare");
    assert.deepEqual([...pathname.searchParams.values()], [target.slug, target.slug]);
    assert.equal(options.redirect, "manual");
    return Response.json({ success: true, data: { game1: game, game2 } }, { headers: {
      "cache-control": cache, ...(certificate && { "x-verdict-projection-certificate": certificate }),
    } });
  };
  assert.deepEqual(await readCertifiedComparison(target, reply(target.certificate)), game);
  assert.equal(await readCertifiedComparison(target, reply(null)), null);
  assert.equal(await readCertifiedComparison(target, reply("b".repeat(64))), null);
  assert.equal(await readCertifiedComparison(target, reply(target.certificate, { ...game, id: "remapped" })), null);
  assert.equal(await readCertifiedComparison(target, reply(target.certificate, game, "public, max-age=60")), null);
});

test("generation preparation binds staged delivery, exact sitemap bytes and the reviewed source", async t => {
  const directory = mkdtempSync(join(tmpdir(), "vp-new-generation-"));
  const files = {};
  const written = [];
  const put = (path, value) => {
    const name = join(directory, path);
    writeFileSync(name, value);
    written.push(name);
    files[path] = createHash("sha256").update(value).digest("hex");
  };
  t.after(() => {
    for (const path of written) rmSync(path, { force: true });
    for (const folder of ["game", "developers"]) rmdirSync(join(directory, folder));
    rmdirSync(directory);
  });
  const origin = "https://www.verdict.games";
  const visible = "00000000-0000-4000-8000-000000000011";
  const routes = ["/", "/about", "/calendar", "/compare", "/deals", "/explore", "/free-to-play", "/lists",
    "/news", "/privacy", "/reviews", "/search", "/terms", "/game/eligible", "/developers/studio"];
  mkdirSync(join(directory, "game"));
  mkdirSync(join(directory, "developers"));
  for (const route of routes) put(route === "/" ? "index.html" : route.slice(1) + ".html", route === "/game/eligible" ? visible : "");
  const sitemap = "<urlset>" + routes.map(route => `<loc>${origin}${route}</loc>`).join("") + "</urlset>";
  put("sitemap.xml", sitemap);
  put("sitemap-catalogue.xml", sitemap);
  const state = { denied, pending: 0, epoch: 4 };
  const d1Receipt = { projectionDigest: next.projectionSha256, visibleIdentitySha256: migrationDigest([[visible, "eligible"]]) };
  const manifest = { epoch: 4, expiresAt: next.expiresAt, sourceDigest: next.projectionSha256,
    tombstonesSha256: migrationDigest(denied), visibleIdentitySha256: d1Receipt.visibleIdentitySha256,
    artifacts: { d1: migrationDigest(d1Receipt), static: migrationDigest(files) } };
  const generation = migrationDigest(manifest);
  const input = { plan: { generation, manifest, manifestSha256: generation, expectedActive: active.generation }, active,
    worker: next, d1Receipt, state, hashes: files, directory, window: { from, until },
    source: { kind: "frozen-projection", complete: true, controlsSha256: next.sourceControlsSha256,
      projectionSha256: next.projectionSha256, sealedAt: from },
    routes: { origin, games: [{ id: visible, slug: "eligible", developer: "Studio", cover_image: "fixture" },
      { id: denied[0], slug: "withdrawn" }] },
    settings: { name: "verdictgames-offline-scoped-preview", assets: { run_worker_first: true, binding: "ASSETS", directory } },
    canaries: { visible: ["/game/eligible", "/developers/studio"], denied: ["/game/withdrawn"] } };
  const prepared = await prepareHostedGenerationCandidate(input);
  assert.equal(prepared.successor.generation, generation);
  assert.equal(prepared.successor.sitemapSha256, files["sitemap-catalogue.xml"]);
  await assert.rejects(prepareHostedGenerationCandidate({ ...input, d1Receipt: { ...d1Receipt, projectionDigest: "wrong" } }), /exact staged D1 receipt/);
  writeFileSync(join(directory, "sitemap-catalogue.xml"), "<urlset/>");
  await assert.rejects(prepareHostedGenerationCandidate(input), /catalogue sitemap differs/);
});

function fixture(t, kind, withWithdrawal = false, withSteam = false, withServing = false) {
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  for (const sql of [...hostedPublicationSchema, publicationWriteBudgetSchema]) database.exec(sql);
  const control = {
    prepare(sql) { return { bind: (...args) => ({
      first: async () => database.prepare(sql).get(...args) ?? null,
      execute: () => {
        const statement = database.prepare(sql);
        return statement.columns().length ? { results: statement.all(...args) } : { meta: statement.run(...args) };
      },
    }) }; },
    async batch(statements) {
      database.exec('BEGIN');
      try {
        const results = statements.map(statement => statement.execute());
        database.exec('COMMIT');
        return results;
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },
  };
  const withdrawal = withWithdrawal ? { commandId: "cccccccc-cccc-4ccc-accc-cccccccccccc",
    receiptSha256: "f".repeat(64), targets: [{ id: denied[0], slug: "withdrawn" }],
    ...(withWithdrawal === "recovery-window" && { recoveryUntil: until + 300_000 }) } : null;
  const release = withdrawal ? { ...next, epoch: active.epoch + 2,
    sourceControlsSha256: withWithdrawal === "existing-controls" ? active.sourceControlsSha256 : "1".repeat(64),
    sitemapSha256: "2".repeat(64), assetSha256: "3".repeat(64) } : withSteam ? { ...next, epoch: active.epoch + 2 } : next;
  const steamScoreCorrection = withSteam ? { purpose: "successor", planSha256: "6".repeat(64),
    actorId: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa", gameIds: ["dddddddd-dddd-4ddd-addd-dddddddddddd"] } : null;
  const manifest = { epoch: release.epoch, expiresAt: release.expiresAt, sourceDigest: release.projectionSha256,
    tombstonesSha256: migrationDigest(denied), artifacts: { static: release.assetSha256, d1: "4".repeat(64) },
    visibleIdentitySha256: "5".repeat(64), ...(withSteam && { steamScoreCorrection }),
    ...(withServing && { fullCatalogueStage: "7".repeat(64), servingPlanSha256: "8".repeat(64),
      servingStaticCheckpointSha256: "a".repeat(64) }) };
  const successor = { ...release, generation: kind === "renewal" ? active.generation : migrationDigest(manifest) };
  const plan = { manifest, manifestSha256: successor.generation, generation: successor.generation, expectedActive: active.generation };
  const rollbackManifest = { servingRollbackOf: successor.generation, sourceDigest: active.projectionSha256,
    epoch: active.epoch, expiresAt: active.expiresAt, tombstonesSha256: manifest.tombstonesSha256,
    artifacts: { static: active.assetSha256 } };
  const rollback = { ...active, generation: migrationDigest(rollbackManifest),
    workerVersion: "abababab-abab-4bab-abab-abababababab", workerContentEtag: "9".repeat(64),
    sourceControlsSha256: successor.sourceControlsSha256 };
  const candidate = { kind, active, successor, plan, from, until, denied, canaries: {},
    ...(withServing && { servingRollback: { release: rollback, manifest: rollbackManifest }, canaries: { runtime: true } }),
    ...(withdrawal && { withdrawal, canaries: { denied: ["/game/withdrawn"] } }),
    ...((withdrawal || withSteam) && { source: { kind: "frozen-projection", complete: true,
      controlsSha256: successor.sourceControlsSha256 } }) };
  const id = migrationDigest(candidate);
  let metered = 19_850;
  const key = Buffer.alloc(32, 4);
  const body = JSON.stringify(candidate);
  const signature = publicationSignature(body, key);
  const opened = openHostedPublication({ body, signature, candidate_sha256: id }, key);
  assert.equal(opened.id, id);
  database.prepare("INSERT INTO hosted_publication_candidate VALUES (1,?,?,?)").run(id, body, signature);
  if (withdrawal || withSteam) {
    for (const file of ["withdrawal-ledger.sql", "source-mutation-barrier.sql", "source-mutation-visibility.sql"]) {
      database.exec(readFileSync(new URL("../database/" + file, import.meta.url), "utf8"));
    }
    database.prepare("UPDATE visibility_epoch SET epoch=?, active_generation=? WHERE slot=1").run(active.epoch, active.generation);
    database.prepare("INSERT INTO visibility_certificate(generation,manifest_sha256,epoch) VALUES(?,?,?)")
      .run(active.generation, active.generation, active.epoch);
    if (withdrawal) {
      database.prepare("INSERT INTO source_mutation_barrier(command_id,intent_sha256) VALUES(?,?)")
        .run(withdrawal.commandId, "b".repeat(64));
      database.prepare(`UPDATE source_mutation_barrier SET outcome='committed',source_xid='42',receipt_sha256=?,
        deleted_games_json='[]',hidden_games_json=? WHERE command_id=?`).run(withdrawal.receiptSha256, JSON.stringify(denied), withdrawal.commandId);
    }
  }
  let now = instant;
  const clock = () => now;
  const reserve = createPublicationWriteBudget(control, async () => ({ plan: "free", scope: "account", rowsWritten: metered,
    utcDay: new Date(now).toISOString().slice(0, 10), observedAt: new Date(now).toISOString() }), { clock });
  const live = { worker: active.workerVersion, generation: active.generation, epoch: active.epoch, sends: 0,
    stateChanges: 0, readCount: 0, rejectProbe: false, failActivation: false, driftAfterPromotion: false, lostResponse: false };
  const hold = async request => {
    const result = await reserve(request);
    if (live.loseReservedHold) {
      live.loseReservedHold = false;
      throw new Error('Fixture reserved write response lost');
    }
    return result;
  };
  const history = [{ id: 'original', version: active.workerVersion, createdAt: instant - 5000 }];
  const cloud = { readDeployment: async () => live.worker, readDeploymentHistory: async () => history.slice(0, 3),
    readLedger: async () => withdrawal || withSteam ? { ...database.prepare(`SELECT e.epoch,e.active_generation AS generation,
      c.manifest_sha256 AS manifestSha256, EXISTS (SELECT 1 FROM source_mutation_barrier WHERE outcome IS NULL) AS pending
      FROM visibility_epoch e LEFT JOIN visibility_certificate c
      ON c.generation=e.active_generation AND c.epoch=e.epoch WHERE e.slot=1`).get(), checkedAt: instant } :
      ({ generation: live.generation, manifestSha256: live.manifest ?? live.generation, epoch: live.epoch, pending: 0, checkedAt: instant }),
    promote: async (version, kind) => {
      live.sends++;
      if (live.unknownBeforeResponse) throw new Error('Unknown provider write');
      live.worker = version;
      history.unshift({ id: 'deployment-' + live.sends, version, createdAt: ++now,
        operation: kind === 'rollback' ? 'Restore the certified catalogue incumbent' : 'Promote the certified catalogue generation' });
      if (live.driftAfterPromotion) live.epoch++;
      if (live.lostResponse) throw new Error("fixture interrupted after commit");
    },
  };
  const servingEvents = [];
  const evidence = {
    async reserveServing() { return live.noServingBudget ? null : { fixture: true }; },
    async suspendServing() {
      assert.equal(live.worker, successor.workerVersion);
      servingEvents.push('suspend');
      live.manifest = 'serving-cutover:' + successor.generation;
      if (live.lostSuspension) throw new Error('Fixture suspension acknowledgement lost');
    },
    async activateServing() {
      assert.equal(live.manifest, 'serving-cutover:' + successor.generation);
      servingEvents.push('forward');
      live.servingState = 'active';
      if (live.lostServingResponse) throw new Error('Fixture serving swap acknowledgement lost');
    },
    async verifyServingForActivation() { assert.equal(live.servingState, 'active'); },
    async verifyServingRollback() { assert.equal(live.manifest, 'serving-cutover:' + successor.generation); },
    async rollbackServing() {
      assert.equal(live.manifest, 'serving-cutover:' + successor.generation);
      servingEvents.push('reverse');
      live.servingState = 'rolled-back';
      if (live.lostReverseResponse) throw new Error('Fixture reverse swap acknowledgement lost');
    },
    async verifyServingRestored(candidate, reversed = false) {
      assert.equal(live.servingState ?? 'staged', reversed ? 'rolled-back' : 'staged');
    },
    async archiveServingSuspension(candidate, release) {
      assert.equal(live.generation, release.generation);
      servingEvents.push('archive');
    },
    async read() {
      live.readCount++;
      if (live.readCount === 2 && live.failBeforePromotion) throw new Error('Fixture pre-promotion error');
      return { ledger: await cloud.readLedger(), source: { checkedAt: instant, generation: active.generation,
        projectionSha256: active.projectionSha256, controlsSha256: active.sourceControlsSha256, restrictionsActive: true },
      staged: { ...successor, checkedAt: instant, workerFirst: true },
      ingress: { checkedAt: instant, routingVersion: active.routingVersion, canonicalReadsPassed: true, withdrawalPathsPassed: true } };
    },
    async verifyGeneration(candidate, proofs, { beforeClaim = false } = {}) {
      assert.equal(proofs.ledger.epoch, candidate.successor.epoch, "Source or visibility drift");
      if (beforeClaim && live.dailyLimit) return 'daily-limit';
    },
    async verifyActivation(candidate) {
      assert.equal((await cloud.readLedger()).epoch, candidate.successor.epoch, 'Source or visibility drift');
      if (live.failActivation) throw new Error("Fixture certificate rejected before activation");
    },
    async verifyAcceptedSource() { assert.ok(!live.sourceDrift, 'Source drift'); },
    async verifyRecovery() {
      assert.ok(!live.sourceDrift, 'Source drift');
      return { checkedAt: now, controlsSha256: active.sourceControlsSha256 };
    },
    async verifyServingRollbackProduction(release) { return this.verifyProduction(release); },
    verifyProduction: async release => !live.rejectProbe && (live.verifyDynamic?.(now) ?? true) &&
      release.routingVersion === (live.routingVersion ?? active.routingVersion) &&
      live.worker === release.workerVersion && live.generation === release.generation,
    async verifyLiveSuccessor(release) {
      const routingVersion = live.routingVersion ?? active.routingVersion;
      return await this.verifyProduction({ ...release, routingVersion }) ? routingVersion : null;
    },
    canRestoreWorker: async () => true,
  };
  const ledger = { async activate(generation, digest, epoch, prior) {
    live.activationAttempts = (live.activationAttempts ?? 0) + 1;
    assert.equal(digest, generation);
    assert.equal(epoch, (await cloud.readLedger()).epoch);
    assert.equal(prior, live.generation);
    if (live.unknownActivationResponse) throw new Error('Fixture certificate response unknown');
    if (withdrawal || withSteam) await createWithdrawalLedger(control).activate(generation, digest, epoch, prior);
    live.stateChanges++;
    live.generation = generation;
    live.manifest = generation;
    if (withServing) servingEvents.push('certificate');
    if (live.activationResponseLost) throw new Error('Fixture certificate response lost after commit');
  } };
  const envelope = { candidate_sha256: id, body, signature };
  return { run: args => runHostedPublication({ candidate, id, envelope, control, catalogue: control, ledger, hold, cloud, evidence, clock, ...args }),
    live, database, history, candidate, envelope, cloud, hold, control, clock, key, servingEvents, advance: time => { now += time; },
    setMetered: value => { metered = value; } };
}

test("Steam promotion waits for exact source settlement and never reopens the old certificate", async t => {
  const fx = fixture(t, "generation", false, true);
  const { actorId: actor, gameIds, planSha256 } = fx.candidate.plan.manifest.steamScoreCorrection;
  const id = "cccccccc-cccc-4ccc-accc-cccccccccccc";
  const targets = { games: gameIds };
  const payload = createHash("sha256").update(JSON.stringify(["steam-score-correction", gameIds, { planSha256 }])).digest("hex");
  const digest = migrationDigest({ actor, payload, targets });
  await assert.rejects(fx.run(), /visibility fence differs/);
  fx.database.prepare(`INSERT INTO source_mutation_barrier(command_id,intent_sha256,automation_intent,reserved_at)
    VALUES(?,?,?,?)`).run(id, digest, JSON.stringify({ id, actor, targets, digest }), Math.floor(instant / 1000));
  await assert.rejects(fx.run(), /visibility fence differs/);
  fx.database.prepare(`UPDATE source_mutation_barrier SET outcome='committed',source_xid='42',receipt_sha256=?,
    deleted_games_json='[]' WHERE command_id=?`).run("b".repeat(64), id);
  fx.database.prepare("UPDATE source_mutation_barrier SET intent_sha256=? WHERE command_id=?").run("c".repeat(64), id);
  await assert.rejects(fx.run(), /committed source barrier differs/);
  fx.database.prepare("UPDATE source_mutation_barrier SET intent_sha256=? WHERE command_id=?").run(digest, id);
  assert.equal(fx.live.sends, 0);
  fx.live.failActivation = true;
  await assert.rejects(fx.run(), /certificate rejected/);
  assert.equal((await fx.cloud.readLedger()).manifestSha256, null);
  assert.equal(fx.live.sends, 1);
  fx.advance(125_000);
  fx.live.failActivation = false;
  assert.equal((await fx.run()).outcome, "reconciled");
  assert.equal(fx.live.sends, 1);
  assert.equal((await fx.cloud.readLedger()).manifestSha256, fx.candidate.successor.generation);
});

function replacementFixture(fx, accepted = false, deployedVersion = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee') {
  const prior = fx.candidate;
  const deployment = { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    version: deployedVersion, createdAt: fx.clock() - 1000 };
  fx.live.worker = deployment.version;
  fx.history.unshift(deployment);
  const replacement = { priorCandidate: fx.envelope.candidate_sha256,
    claimedAt: fx.database.prepare('SELECT claim_utc FROM hosted_publication_transition').get().claim_utc,
    ledgerGeneration: accepted ? prior.successor.generation : prior.active.generation, deployment };
  const expiresAt = fx.clock() + 1_800_000;
  const manifest = { ...prior.plan.manifest, epoch: prior.successor.epoch + 1, expiresAt };
  const generation = migrationDigest(manifest);
  const successor = { ...prior.successor, epoch: manifest.epoch, expiresAt, generation,
    workerVersion: 'ffffffff-ffff-4fff-8fff-ffffffffffff' };
  const candidate = { ...prior, active: accepted ? prior.successor : prior.active, replacement, successor,
    plan: { ...prior.plan, manifest, manifestSha256: generation, generation, expectedActive: replacement.ledgerGeneration },
    from: fx.clock() - 500, until: fx.clock() + 600_000 };
  const id = migrationDigest(candidate);
  const body = JSON.stringify(candidate);
  const envelope = { body, signature: publicationSignature(body, fx.key), candidate_sha256: id };
  openHostedPublication(envelope, fx.key);
  fx.database.exec(replacementTrigger);
  const visibilityDatabaseId = stageFixtureWorker(fx, successor);
  return { candidate, id, envelope, enqueue: () => enqueueHostedPublication({ candidate, id, envelope,
    control: fx.control, cloud: fx.cloud, hold: fx.hold, config: { visibilityDatabaseId }, now: fx.clock,
    openPrior: envelope => openHostedPublication(envelope, fx.key),
    verifySource: async () => { assert.ok(!fx.live.sourceDrift, 'Changed fixture source controls'); } }) };
}

test('signed withdrawal replacement atomically fences a late activation and keeps every denial', async t => {
  const fx = fixture(t, 'generation', true);
  fx.live.unknownActivationResponse = true;
  await assert.rejects(fx.run(), /response unknown/);
  fx.advance(120_100);
  const retry = replacementFixture(fx);
  fx.setMetered(95_000);
  await assert.rejects(retry.enqueue(), /outside its write budget/);
  assert.equal((await fx.cloud.readLedger()).epoch, fx.candidate.successor.epoch);
  fx.setMetered(1_000);
  fx.live.sourceDrift = true;
  await assert.rejects(retry.enqueue(), /Changed fixture source controls/);
  assert.equal((await fx.cloud.readLedger()).epoch, fx.candidate.successor.epoch);
  fx.live.sourceDrift = false;
  const observed = fx.history[0];
  fx.history[0] = { ...observed, id: active.workerVersion };
  await assert.rejects(retry.enqueue(), /Reviewed replacement deployment changed/);
  fx.history[0] = observed;
  assert.equal((await retry.enqueue()).outcome, 'withdrawal-replacement-queued');
  assert.equal((await retry.enqueue()).outcome, 'already-queued');
  assert.equal((await fx.cloud.readLedger()).manifestSha256, null);
  assert.equal((await fx.cloud.readLedger()).epoch, retry.candidate.successor.epoch);
  await assert.rejects(createWithdrawalLedger(fx.control).activate(fx.candidate.successor.generation,
    fx.candidate.successor.generation, fx.candidate.successor.epoch, active.generation), /not eligible/);
  assert.equal(fx.database.prepare("SELECT count(*) n FROM hosted_publication_transition_event WHERE event='recovered'").get().n, 1);
  fx.live.unknownActivationResponse = false;
  assert.equal((await fx.run(retry)).outcome, 'accepted');
  assert.equal((await fx.cloud.readLedger()).generation, retry.candidate.successor.generation);
  assert.equal(fx.database.prepare('SELECT count(*) n FROM visibility_denied_games').get().n, 1);
});

test('replacement preserves an accepted journal row after expiry or unrelated deployment', async t => {
  for (const expired of [false, true]) {
    const fx = fixture(t, 'generation', true);
    assert.equal((await fx.run()).outcome, 'accepted');
    fx.advance(expired ? fx.candidate.successor.expiresAt - instant + 1000 : 180_000);
    const retry = replacementFixture(fx, true, expired ? fx.candidate.successor.workerVersion : undefined);
    assert.equal((await retry.enqueue()).outcome, 'withdrawal-replacement-queued');
    assert.equal((await fx.run(retry)).outcome, 'accepted');
    assert.equal(fx.database.prepare('SELECT count(*) n FROM hosted_publication_transition WHERE accepted_utc IS NOT NULL').get().n, 2);
  }
});

test("a settled withdrawal replaces the fenced certificate and never restores the old epoch", async t => {
  const fx = fixture(t, "generation", true);
  assert.equal((await fx.cloud.readLedger()).manifestSha256, null);
  fx.live.activationResponseLost = true;
  await assert.rejects(fx.run(), /response lost after commit/);
  fx.live.activationResponseLost = false;
  assert.equal((await fx.run()).outcome, "reconciled");
  assert.equal(fx.live.sends, 1);
  assert.equal(fx.live.stateChanges, 1);
  assert.equal((await fx.cloud.readLedger()).epoch, active.epoch + 2);
  assert.equal(fx.database.prepare("SELECT count(*) AS n FROM visibility_denied_games").get().n, 1);
});

test("withdrawal publication fails closed on receipt drift, missing quota and partial promotion", async t => {
  const drift = fixture(t, "generation", true);
  drift.database.prepare("UPDATE source_mutation_barrier SET receipt_sha256=?").run("a".repeat(64));
  await assert.rejects(drift.run(), /durable withdrawal receipt/);
  assert.equal(drift.live.sends, 0);
  const quota = fixture(t, "generation", true);
  quota.setMetered(95_000);
  await assert.rejects(quota.run(), /claim unavailable/);
  assert.equal(quota.live.sends, 0);

  const interrupted = fixture(t, "generation", true);
  interrupted.live.failActivation = true;
  await assert.rejects(interrupted.run(), /certificate rejected/);
  assert.equal(interrupted.live.sends, 1);
  assert.equal((await interrupted.cloud.readLedger()).manifestSha256, null);
  interrupted.advance(120_100);
  interrupted.live.failActivation = false;
  assert.equal((await interrupted.run()).outcome, "withdrawal-activation-recovered");
  assert.equal(interrupted.live.sends, 1);
  assert.equal(interrupted.live.stateChanges, 1);

  const ambiguous = fixture(t, "generation", true);
  ambiguous.live.unknownActivationResponse = true;
  await assert.rejects(ambiguous.run(), /response unknown/);
  ambiguous.advance(120_100);
  await assert.rejects(ambiguous.run(), /response unknown/);
  ambiguous.advance(60_100);
  await assert.rejects(ambiguous.run(), /requires exact successor recovery/);
  assert.equal(ambiguous.live.sends, 1);
  assert.equal(ambiguous.live.activationAttempts, 2);
  assert.equal((await ambiguous.cloud.readLedger()).manifestSha256, null);
});

test("withdrawal replays only the exact ambiguous activation after renewed evidence", async t => {
  const fx = fixture(t, "generation", true);
  fx.live.unknownActivationResponse = true;
  await assert.rejects(fx.run(), /response unknown/);
  fx.advance(120_100);
  fx.live.unknownActivationResponse = false;
  const results = await Promise.allSettled([fx.run(), fx.run()]);
  assert.ok(results.some(result => result.status === "fulfilled" && result.value.outcome === "withdrawal-activation-recovered"));
  assert.equal(fx.live.activationAttempts, 2);
  assert.equal(fx.live.sends, 1);
  assert.equal(fx.live.stateChanges, 1);
  assert.equal(fx.database.prepare("SELECT count(*) AS n FROM visibility_denied_games").get().n, 1);
});

test("a signed recovery window covers only the promoted withdrawal successor", async t => {
  for (const withWithdrawal of [true, "recovery-window"]) {
    const fx = fixture(t, "generation", withWithdrawal);
    fx.live.failActivation = true;
    await assert.rejects(fx.run(), /certificate rejected/);
    fx.advance(until - instant + 1_000);
    fx.live.failActivation = false;
    if (withWithdrawal === "recovery-window") {
      assert.equal((await fx.run()).outcome, "withdrawal-activation-recovered");
    } else {
      await assert.rejects(fx.run(), /requires exact successor recovery/);
      assert.equal((await fx.cloud.readLedger()).manifestSha256, null);
    }
    assert.equal(fx.live.sends, 1);
  }
  const drift = fixture(t, "generation", "recovery-window");
  drift.live.failActivation = true;
  await assert.rejects(drift.run(), /certificate rejected/);
  drift.advance(120_100);
  drift.history.unshift({ id: 'unrelated', version: 'dddddddd-dddd-4ddd-addd-dddddddddddd', createdAt: instant + 1_000 });
  await assert.rejects(drift.run(), /requires exact successor recovery/);
  assert.equal(drift.live.sends, 1);
  assert.equal((await drift.cloud.readLedger()).manifestSha256, null);
});

test("an interrupted withdrawal claim can retry after proving promotion never started", async t => {
  const fx = fixture(t, "generation", true);
  fx.live.failBeforePromotion = true;
  await assert.rejects(fx.run(), /pre-promotion error/);
  fx.advance(120_100);
  assert.equal((await fx.run()).outcome, "withdrawal-claim-recovered");
  assert.equal((await fx.cloud.readLedger()).manifestSha256, null);
  assert.equal((await fx.run()).outcome, "accepted");
  assert.equal(fx.live.sends, 1);
});

test("concurrent publishers admit one withdrawal successor and one certificate", async t => {
  const fx = fixture(t, "generation", true);
  const results = await Promise.allSettled([fx.run(), fx.run()]);
  assert.ok(results.some(result => result.status === "fulfilled" && result.value.outcome === "accepted"));
  assert.equal(fx.live.sends, 1);
  assert.equal(fx.live.stateChanges, 1);
  assert.equal((await fx.cloud.readLedger()).manifestSha256, fx.candidate.successor.generation);
});

test("another withdrawal can reuse the already installed source controls", async t => {
  const fx = fixture(t, "generation", "existing-controls");
  assert.equal(fx.candidate.active.sourceControlsSha256, fx.candidate.successor.sourceControlsSha256);
  assert.equal((await fx.run()).outcome, "accepted");
});

test('an authenticated daily quota deferral leaves the candidate queued without a claim', async t => {
  const fx = fixture(t, 'generation');
  fx.live.dailyLimit = true;
  assert.deepEqual(await fx.run(), { outcome: 'projection-quota-deferred', generation: fx.candidate.successor.generation });
  assert.equal(fx.live.sends, 0);
  assert.equal(fx.database.prepare('SELECT count(*) AS total FROM hosted_publication_transition').get().total, 0);
  fx.live.dailyLimit = false;
  assert.equal((await fx.run()).outcome, 'accepted');
});

test("a signed renewal admits one promotion and persists its exact receipt after a lost Cloudflare response", async t => {
  const fx = fixture(t, "renewal");
  fx.live.lostResponse = true;
  assert.equal((await fx.run()).outcome, "accepted");
  assert.equal((await fx.run()).outcome, "already-accepted");
  assert.equal(fx.live.sends, 1);
  assert.equal(fx.live.stateChanges, 0);
  assert.equal(fx.database.prepare("SELECT count(*) as count FROM hosted_publication_transition WHERE accepted_utc IS NOT NULL").get().count, 1);
});

test("a staged generation publishes a new certificate once and reconciles a failed post-publication check by readback", async t => {
  const fx = fixture(t, "generation");
  fx.live.rejectProbe = true;
  await assert.rejects(fx.run(), /failed production acceptance/);
  fx.live.routingVersion = 'dpl_NewProductionRoutes';
  await assert.rejects(fx.run(), /live successor failed acceptance/);
  fx.live.rejectProbe = false;
  const receipt = await fx.run();
  assert.equal(receipt.outcome, "reconciled");
  assert.equal(receipt.routingVersion, fx.live.routingVersion);
  assert.notEqual(fx.candidate.successor.routingVersion, receipt.routingVersion);
  assert.equal(fx.live.sends, 1);
  assert.equal(fx.live.stateChanges, 1);
});

test("stale dynamic fallback under exhausted admission leaves the same claim for reconciliation after rollover", async t => {
  const fx = fixture(t, "generation");
  fx.database.exec(admissionSchema);
  fx.database.exec(acceptanceAdmissionSchema);
  const sql = { exec: (statement, ...params) => ({ toArray: () => fx.database.prepare(statement).all(...params) }) };
  fx.database.prepare("INSERT INTO admission VALUES (1,?, ?, 36000, 300, 0)").run("projection", readWindow(instant).start);
  const signed = { cover: "verified Steam portrait", steamReviews: { total: 55902 } };
  const fallback = { cover: "older RAWG cover", steamReviews: null };
  fx.live.verifyDynamic = now => {
    const window = readWindow(now);
    const result = window && reserveLane(sql, "projection", window.start, now).ok ? signed : fallback;
    return migrationDigest(result) === migrationDigest(signed);
  };
  await assert.rejects(fx.run(), /failed production acceptance/);
  const claim = () => fx.database.prepare("SELECT candidate_sha256,claim_utc,accepted_utc FROM hosted_publication_transition").get();
  const original = claim();
  assert.equal(original.accepted_utc, null);
  await assert.rejects(fx.run(), /live successor failed acceptance/);
  assert.deepEqual(claim(), original);
  fx.advance(3_600_000);
  assert.equal((await fx.run()).outcome, "reconciled");
  const accepted = claim();
  assert.equal(accepted.candidate_sha256, original.candidate_sha256);
  assert.equal(accepted.claim_utc, original.claim_utc);
  assert.ok(accepted.accepted_utc);
  assert.equal(fx.live.sends, 1);
  assert.equal(fx.live.stateChanges, 1);
});

test("a conclusively rolled-back claim is retained and admits one newly verified attempt", async t => {
  const before = fixture(t, "generation");
  before.live.failActivation = true;
  await assert.rejects(before.run(), /certificate rejected/);
  assert.equal(before.live.worker, active.workerVersion);
  assert.equal(before.live.sends, 2);
  assert.equal((await before.run()).outcome, 'claim-settling');
  before.advance(121_000);
  assert.equal((await before.run()).reason, 'rolled-back');
  assert.equal(before.live.sends, 2, 'Reconciliation itself did not promote');
  before.live.failActivation = false;
  assert.equal((await before.run()).outcome, 'accepted');
  assert.equal(before.live.sends, 3);
  const events = before.database.prepare("SELECT event,proof FROM hosted_publication_transition_event WHERE event='recovered'").all();
  assert.equal(events.length, 1);
  assert.deepEqual(JSON.parse(events[0].proof).envelope, before.envelope);

});

test("visibility drift leaves the successor blocked and preserves the outstanding claim", async t => {
  const drift = fixture(t, "generation");
  drift.live.driftAfterPromotion = true;
  await assert.rejects(drift.run(), /visibility drift/);
  assert.equal(drift.live.sends, 1);
  assert.equal(drift.live.stateChanges, 0);
  drift.advance(121_000);
  await assert.rejects(drift.run(), /different visibility fence/);
});

test("a journaled failure before promotion recovers, while an ambiguous post remains closed", async t => {
  const before = fixture(t, 'generation');
  before.live.failBeforePromotion = true;
  await assert.rejects(before.run(), /Fixture pre-promotion/);
  before.advance(121_000);
  assert.equal((await before.run()).reason, 'before-promotion');
  assert.equal(before.live.sends, 0);
  assert.equal((await before.run()).outcome, 'accepted');

  const ambiguous = fixture(t, 'generation');
  ambiguous.live.unknownBeforeResponse = true;
  await assert.rejects(ambiguous.run(), /Unconfirmed deployment/);
  ambiguous.advance(121_000);
  await assert.rejects(ambiguous.run(), /ambiguous deployment history/);
  assert.equal(ambiguous.live.sends, 1);
});

test("legacy rollback requires history, current source controls and a metered acknowledgement", async t => {
  const fx = fixture(t, 'generation');
  const { workerVersion: target } = fx.candidate.successor;
  fx.database.prepare('INSERT INTO hosted_publication_transition VALUES (?,?,?,?,NULL,NULL)')
    .run(active.workerVersion, target, fx.envelope.candidate_sha256, new Date(instant).toISOString());
  fx.history.unshift({ id: 'attempt', version: target, createdAt: instant + 1, operation: 'Promote the certified catalogue generation' });
  fx.history.unshift({ id: 'rollback', version: active.workerVersion, createdAt: instant + 2, operation: 'Promote the certified catalogue generation' });
  fx.advance(121_000);
  fx.live.sourceDrift = true;
  await assert.rejects(fx.run(), /Source drift/);
  fx.live.sourceDrift = false;
  fx.setMetered(95_000);
  await assert.rejects(fx.run(), /outside its write budget/);
  fx.setMetered(100);
  assert.equal((await fx.run()).reason, 'rolled-back');
  assert.equal(fx.live.sends, 0);
});

test('withdrawal acknowledgement only accepts an outstanding live certificate without activation or replay',async t=>{
  const fx = fixture(t, 'generation', true);
  const options = { recoverOnly: true, reconcileUntil: fx.candidate.until };
  await assert.rejects(fx.run(options), /Reconciliation requires/);
  fx.live.rejectProbe = true;
  await assert.rejects(fx.run(), /failed production acceptance/);
  await assert.rejects(fx.run(options), /live successor failed acceptance/);
  fx.live.rejectProbe = false;
  await assert.rejects(fx.run({ ...options, reconcileUntil: 0 }), /expired reconciliation/);
  assert.equal((await fx.run(options)).outcome, 'reconciled');
  await assert.rejects(fx.run(options), /Reconciliation requires/);
  assert.equal(fx.live.sends, 1);
  assert.equal(fx.live.stateChanges, 1);
});
test('a committed certificate with a lost response is acknowledged without rollback or replay', async t => {
  const fx = fixture(t, 'generation');
  fx.live.activationResponseLost = true;
  await assert.rejects(fx.run(), /Fixture certificate response lost/);
  assert.equal(fx.live.worker, fx.candidate.successor.workerVersion);
  fx.live.loseReservedHold = true;
  await assert.rejects(fx.run(), /Fixture reserved write response lost/);
  fx.advance(61_000);
  assert.equal((await fx.run()).outcome, 'reconciled');
  assert.equal(fx.live.sends, 1);
  assert.equal(fx.live.stateChanges, 1);
});

test('an ambiguous activation response keeps the Worker fenced and blocks automatic rollback', async t => {
  const fx = fixture(t, 'generation');
  fx.live.unknownActivationResponse = true;
  await assert.rejects(fx.run(), /Fixture certificate response unknown/);
  assert.equal(fx.live.worker, fx.candidate.successor.workerVersion);
  fx.advance(121_000);
  await assert.rejects(fx.run(), /ambiguous deployment history/);
  assert.equal(fx.live.sends, 1);
  assert.equal(fx.live.stateChanges, 0);
});

test('an interrupted promoted Worker can be rolled back once under the unchanged certificate', async t => {
  const fx = fixture(t, 'generation');
  const previous = active.workerVersion;
  const target = fx.candidate.successor.workerVersion;
  const at = new Date(instant).toISOString();
  const id = fx.envelope.candidate_sha256;
  fx.database.prepare('INSERT INTO hosted_publication_transition VALUES (?,?,?,?,NULL,NULL)').run(previous,target,id,at);
  const add = fx.database.prepare('INSERT INTO hosted_publication_transition_event VALUES (?,?,?,?,?,?,NULL)');
  for (const event of ['claimed','promotion-intent']) add.run(previous,at,target,id,event,at);
  await fx.cloud.promote(target, 'generation');
  fx.advance(121_000);
  assert.equal((await fx.run()).reason, 'rolled-back');
  assert.equal(fx.live.worker, previous);
  assert.equal(fx.live.sends, 2);
  assert.equal(fx.database.prepare("SELECT count(*) AS count FROM hosted_publication_transition_event WHERE event='rollback-intent'").get().count, 1);
});

test('a repeat rollback disallows the same upload and admits a different signed candidate', async t => {
  const fx = fixture(t, 'generation');
  fx.live.failActivation = true;
  for (let count = 0; count < 2; count++) {
    await assert.rejects(fx.run(), /Fixture certificate rejected/);
    fx.advance(121_000);
    assert.equal((await fx.run()).reason, 'rolled-back');
  }
  await assert.rejects(fx.run(), /claim unavailable/);
  assert.equal(fx.live.sends, 4);
  const candidate = { ...fx.candidate, successor: { ...fx.candidate.successor,
    workerVersion: 'cccccccc-cccc-4ccc-cccc-cccccccccccc' } };
  const id = migrationDigest(candidate);
  const body = JSON.stringify(candidate);
  const envelope = { body, signature: publicationSignature(body, Buffer.alloc(32, 4)), candidate_sha256: id };
  fx.database.prepare('UPDATE hosted_publication_candidate SET candidate_sha256=?,body=?,signature=? WHERE slot=1')
    .run(id, body, envelope.signature);
  fx.live.failActivation = false;
  assert.equal((await fx.run({ candidate, id, envelope })).outcome, 'accepted');
  assert.equal(fx.database.prepare("SELECT count(*) AS count FROM hosted_publication_transition_event WHERE event='recovered'").get().count, 2);
});

test("account-wide recovery margin and signed candidate are required before any Worker change", async t => {
  const fx = fixture(t, "renewal");
  fx.setMetered(94_997);
  await assert.rejects(fx.run(), /claim/i);
  assert.equal(fx.live.sends, 0);
  const key = Buffer.alloc(32);
  const body = JSON.stringify({ an: "unreviewed object" });
  assert.throws(() => openHostedPublication({ body: body + " ", signature: publicationSignature(body, key) }, key), /signature/);
});

test("an empty withdrawal ledger still requires negative route canaries in a signed candidate", t => {
  const { database } = fixture(t, "generation");
  const stored = database.prepare("SELECT body FROM hosted_publication_candidate WHERE slot=1").get();
  const candidate = { ...JSON.parse(stored.body), denied: [], canaries: { denied: ["/game/excluded"] } };
  const key = Buffer.alloc(32, 4);
  const opened = value => {
    const body = JSON.stringify(value);
    return openHostedPublication({ body, signature: publicationSignature(body, key) }, key);
  };
  assert.deepEqual(opened(candidate).candidate.denied, []);
  assert.throws(() => opened({ ...candidate, canaries: { denied: [] } }), /Invalid hosted publication release/);
});

test("hosted REST adapters pin targets, refuse redirects and require exact metering and free subscription", async () => {
  const accountId = "1".repeat(32);
  const databaseId = active.workerVersion;
  let redirected = false;
  const seen = [];
  const fetchFixture = async (input, options) => {
    const url = new URL(input);
    assert.equal(options.redirect, "manual");
    seen.push([url.host, url.pathname, options.headers.Authorization]);
    if (redirected) return Response.redirect("https://example.invalid");
    if (url.pathname.endsWith("/query")) return Response.json({ success: true,
      result: [{ success: true, meta: { rows_written: 0 }, results: [{ found: 1 }] }] });
    if (url.pathname.endsWith("/subscriptions")) return Response.json({ success: true,
      result: [{ rate_plan: { id: "workers-free-fixture" }, state: "Provisioned", price: 0 }] });
    if (url.pathname.endsWith("/graphql")) return Response.json({ data: { viewer: { accounts: [{ daily: [{ dimensions: {date: new Date(instant).toISOString().slice(0,10)}, sum: { rowsRead: 45, rowsWritten: 10 } }] }] } } },
      { headers: { date: new Date(instant).toUTCString() } });
    if (url.pathname.endsWith("/aliases")) {
      return Response.json({ aliases: [{ alias: "www.verdict.games" }, { alias: "verdict.games" }] });
    }
    return Response.json({ id: active.routingVersion, url: "fixture.vercel.app",
      project: { id: "prj_fixture" }, target: "production", readyState: "READY" });
  };
  const d1 = createPublicationD1({ accountId, databaseId, readToken: "read-fixture", writeToken: "write-fixture", send: fetchFixture });
  assert.deepEqual(await d1.prepare("SELECT found").bind().first(), { found: 1 });
  assert.match(seen[0][2], /read-fixture/);
  await d1.prepare("UPDATE fixture SET column=1").bind().first();
  assert.match(seen[1][2], /write-fixture/);
  assert.deepEqual(await verifyPublicationRouting({ vercelProjectId: "prj_fixture", vercelTeamId: "team_fixture" },
    "route-fixture", active, fetchFixture), { routingVersion: active.routingVersion, origin: "https://fixture.vercel.app" });
  const args = { accountId, analyticsToken: "analytics-fixture", billingToken: "bill-fixture", otherSubscriptionIds: ["r2_paid"],
    workersFreeProductId: "workers-free-fixture", send: fetchFixture, clock: () => instant };
  assert.equal((await readPublicationQuota(args)).rowsWritten, 10);
  await assert.rejects(readPublicationQuota({ ...args, workersFreeProductId: "workers-other-fixture" }),
    /Free quota readback/);
  redirected = true;
  await assert.rejects(d1.prepare("SELECT found").bind().first(), /D1 returned HTTP 302/);
  assert.ok(seen.every(([host]) => ["api.cloudflare.com", "api.vercel.com"].includes(host)));
  const ref = "a".repeat(20);
  assert.match(publicationSourceAddress(`postgres://catalogue_publisher_probe:fixture@db.${ref}.supabase.co:5432/postgres`, ref), /^postgres:/);
  assert.throws(() => publicationSourceAddress(`postgres://postgres:fixture@db.${ref}.supabase.co:5432/postgres`, ref), /restricted login/);
});

test("Vercel auth uses one short-lived read-only token for the single pinned project", async () => {
  const config = { vercelIntegrationId: "oac_fixture", vercelInstallationId: "icfg_fixture",
    vercelTeamId: "team_fixture", vercelProjectId: "prj_fixture" };
  const clientSecret = "client-secret-fixture";
  const accessToken = "installation-token-fixture";
  const scopes = ["read:integration-configuration", "read:deployment", "read:project"];
  let token = { access_token: accessToken, token_type: "Bearer", expires_in: 3600,
    team_id: config.vercelTeamId, installation_id: config.vercelInstallationId, scope: scopes.join(" ") };
  let installation = { id: config.vercelInstallationId, integrationId: config.vercelIntegrationId, ownerId: config.vercelTeamId,
    projectSelection: "selected", projects: [config.vercelProjectId], scopes };
  let aliases = [{ alias: "verdict.games" }, { alias: "www.verdict.games" }];
  const send = async (url, options) => {
    assert.equal(url.origin, "https://api.vercel.com");
    assert.equal(options.redirect, "manual");
    if (url.pathname === "/v2/oauth/access_token") {
      assert.equal(options.method, "POST");
      assert.equal(options.headers.Authorization, `Basic ${Buffer.from(`oac_fixture:${clientSecret}`).toString("base64")}`);
      assert.deepEqual(Object.fromEntries(options.body), { grant_type: "client_credentials", installation_id: "icfg_fixture" });
      return Response.json(token);
    }
    assert.equal(options.method, "GET");
    assert.equal(options.headers.Authorization, `Bearer ${accessToken}`);
    assert.equal(url.searchParams.get("teamId"), "team_fixture");
    if (url.pathname === "/v1/integrations/configuration/icfg_fixture") return Response.json(installation);
    if (url.pathname === `/v2/deployments/${active.routingVersion}/aliases`) return Response.json({ aliases });
    assert.ok(["/v13/deployments/www.verdict.games", "/v13/deployments/verdict.games"].includes(url.pathname));
    return Response.json({ id: active.routingVersion, url: "fixture.vercel.app",
      project: { id: config.vercelProjectId }, target: "production", readyState: "READY" });
  };
  assert.equal(await readVercelPublicationToken(config, clientSecret, send), accessToken);
  assert.deepEqual(await verifyPublicationRouting(config, accessToken, active, send),
    { routingVersion: active.routingVersion, origin: "https://fixture.vercel.app" });
  aliases = aliases.slice(0, 1);
  await assert.rejects(verifyPublicationRouting(config, accessToken, active, send), /aliases differ/);
  installation = { ...installation, projectSelection: "all" };
  await assert.rejects(readVercelPublicationToken(config, clientSecret, send), /unexpected access/);
  token = { ...token, scope: token.scope + " write:deployment" };
  await assert.rejects(readVercelPublicationToken(config, clientSecret, send), /outside the pinned read-only installation/);
  const redirect = async () => new Response(null, { status: 302 });
  await assert.rejects(readVercelPublicationToken(config, clientSecret, redirect), /HTTP 302/);
});

test("routing uses both live aliases and rejects split, preview, foreign and stale signed releases", async () => {
  const config = { vercelTeamId: "team_fixture", vercelProjectId: "prj_fixture",
    incumbentRoutingVersion: "dpl_staleRelease", vercelOrigin: "https://stale.vercel.app" };
  const live = { id: "dpl_latestRelease", url: "latest.vercel.app", project: { id: config.vercelProjectId },
    target: "production", readyState: "READY" };
  let apex = live;
  const send = async (url, options) => {
    assert.equal(url.origin, "https://api.vercel.com");
    assert.equal(url.searchParams.get("teamId"), config.vercelTeamId);
    assert.equal(options.redirect, "manual");
    if (url.pathname === "/v13/deployments/www.verdict.games") return Response.json(live);
    if (url.pathname === "/v13/deployments/verdict.games") return Response.json(apex);
    assert.equal(url.pathname, "/v2/deployments/dpl_latestRelease/aliases");
    return Response.json({ aliases: [{ alias: "www.verdict.games" }, { alias: "verdict.games" }] });
  };
  assert.deepEqual(await verifyPublicationRouting(config, "fixture", undefined, send),
    { routingVersion: live.id, origin: `https://${live.url}` });
  await assert.rejects(verifyPublicationRouting(config, "fixture", active, send), /aliases differ/);
  for (const change of [{ id: "dpl_splitRelease" }, { target: "preview" }, { readyState: "BUILDING" },
    { project: { id: "prj_other" } }, { url: "latest.vercel.app.attacker.invalid" }]) {
    apex = { ...live, ...change };
    await assert.rejects(verifyPublicationRouting(config, "fixture", undefined, send), /aliases differ/);
  }
});

test("a staged Worker must bind the exact certificate, asset and sitemap digests and visibility database", async () => {
  const plain = (name, text) => ({ name, text, type: "plain_text" });
  const bindings = [plain("PUBLIC_CATALOGUE_GENERATION", next.generation), plain("PUBLICATION_ASSET_SHA256", next.assetSha256),
    plain("PUBLICATION_SITEMAP_SHA256", next.sitemapSha256), plain("PUBLICATION_EXPIRES_AT", String(next.expiresAt)),
    plain("PUBLICATION_WORKER_FIRST", "1"), { name: "VISIBILITY", type: "d1", id: active.workerVersion },
    { name: "ASSETS", type: "assets" }];
  const assets = { raw_run_worker_first: true, serve_directly: false };
  const cloud = { readVersion: async () => ({ resources: { bindings, script: { etag: next.workerContentEtag, handlers: ["fetch"] },
    script_runtime: { assets } } }) };
  assert.equal((await verifyStagedWorker(cloud, next, { visibilityDatabaseId: active.workerVersion }, () => instant)).workerFirst, true);
  await assert.rejects(verifyStagedWorker(cloud, next, { visibilityDatabaseId: next.workerVersion }), /bindings differ/);
  assets.serve_directly = true;
  await assert.rejects(verifyStagedWorker(cloud, next, { visibilityDatabaseId: active.workerVersion }), /bindings differ/);
});

test("frozen source checks use one bounded read-only catalogue transaction and reject a changed control stamp", async () => {
  let xid = 10;
  const tx = async parts => {
    const statement = parts.join("");
    if (statement.includes("FROM pg_trigger t")) return Array.from({ length: 5 }, () => ({ tgenabled: "A", trigger_xid: xid }));
    if (statement.includes("FROM pg_policy")) return Array.from({ length: 5 }, () => ({ relrowsecurity: true, polpermissive: false,
      polcmd: "r", roles: ["anon", "authenticated"] }));
    assert.match(statement, /COUNT\(\*\)/i);
    return [{ enabled: 0 }];
  };
  tx.unsafe = statement => ({ simple: async () => {
    assert.match(statement, /lock_timeout='250ms'.*statement_timeout='1500ms'.*transaction_timeout='4500ms'/);
  } });
  const sql = { begin: async (mode, callback) => {
    assert.equal(mode, "isolation level repeatable read read only");
    return callback(tx);
  } };
  const controls = await readPublicationSourceControls(sql);
  const successor = { ...next, sourceControlsSha256: controls.sha256 };
  const candidate = { kind: "renewal", active, successor, from, source: { sealedAt: from, kind: "frozen-projection",
    projectionSha256: successor.projectionSha256, controlsSha256: controls.sha256, complete: true } };
  assert.equal((await verifyPublicationSource(candidate, sql, null, () => instant)).restrictionsActive, true);
  xid++;
  await assert.rejects(verifyPublicationSource(candidate, sql, null, () => instant), /controls drifted/);
});

test("production probes insist on denial through the edge, origin and bypass and hash the actual sitemap bytes", async () => {
  const payload = "<urlset/>";
  const headers = { "cache-control": "no-store", "x-verdict-generation": next.generation };
  let exposed = false;
  let protection = null;
  const called = [];
  const contract = publicationCanaries({ workerOrigin: "https://fixture.workers.dev" }, { origin: "https://fixture.vercel.app" },
    { visible: ["/game/hades", "/developers/fixture"], denied: ["/game/private-fixture"] }, async (input, options) => {
      const url = new URL(input);
      called.push([url.hostname, url.search]);
      assert.equal(options.redirect, "manual");
      if (url.pathname === "/sitemap-catalogue.xml") return new Response(payload, { headers });
      if (url.pathname === "/game/private-fixture") {
        if (url.hostname.endsWith(".vercel.app") && protection) return new Response(null,
          { status: 302, headers: { ...headers, server: "Vercel", location: protection } });
        return new Response(null, { status: exposed && url.hostname.endsWith(".vercel.app") ? 200 : 404, headers });
      }
      return new Response(null, { headers });
    });
  assert.equal(await contract.checkVisible(next), true);
  assert.equal(await contract.checkSitemap({ ...next, sitemapSha256: createHash("sha256").update(payload).digest("hex") }), true);
  assert.equal(await contract.checkSitemap(next), false);
  assert.equal(await contract.checkDenials(), true);
  assert.ok(called.some(([, query]) => query === "?__vg_incumbent=1"));
  exposed = true;
  assert.equal(await contract.checkDenials(), false);
  protection = "https://vercel.com/sso-api?fixture=1";
  assert.equal(await contract.checkDenials(), true);
  protection = "https://vercel.com/different-path";
  assert.equal(await contract.checkDenials(), false);
});

test("disabled deployments cannot establish a withdrawal and diagnostics omit private evidence", async () => {
  const errors = [];
  const contract = publicationCanaries({ workerOrigin: "https://fixture.workers.dev" }, { origin: "https://fixture.vercel.app" },
    { visible: ["/game/hades", "/developers/fixture"], denied: ["/game/private-fixture"] },
    async input => new URL(input).hostname.endsWith(".dev")
      ? new Response(null, { status: 404, headers: { "cache-control": "no-store" } })
      : new Response("private body", { status: 402, headers: {
        "cache-control": "public, max-age=0, must-revalidate", "x-vercel-error": "DEPLOYMENT_DISABLED", "x-extra": "private",
      } }), { reportDenialFailure: value => errors.push(value) });
  assert.equal(await contract.checkDenials(), false);
  assert.deepEqual(errors, ["Withdrawal probe failed on canonical HTTP 402 DEPLOYMENT_DISABLED, direct HTTP 402 DEPLOYMENT_DISABLED, fallback HTTP 402 DEPLOYMENT_DISABLED"]);
});

test("changed publication probes require the inspected document bytes on the canonical route", async () => {
  const expected = "<html>Provider rating 81</html>";
  const headers = { "cache-control": "no-store", "x-verdict-generation": next.generation, "content-type": "text/html" };
  let visible = expected;
  const proofs = publicationCanaries({ workerOrigin: "https://fixture.workers.dev" }, { origin: "https://fixture.vercel.app" },
    { visible: ["/game/fixture", "/developers/fixture"], denied: ["/game/private"],
      changedDocuments: { "/game/fixture": createHash("sha256").update(expected).digest("hex") } }, async (input, { method }) => {
      if (method === "HEAD") return new Response(null, { headers });
      assert.equal(input, "https://www.verdict.games/game/fixture");
      return new Response(visible, { headers });
    });
  assert.equal(await proofs.checkVisible(next), true);
  visible = "<html>Provider rating 82</html>";
  assert.equal(await proofs.checkVisible(next), false);
});

test('a signed discovery release also requires live assets under its generation', async () => {
  const asset = '/catalogue-runtime/_next/static/chunks/game.js';
  const html = `<html><main>Fixture</main><script src="${asset}"></script></html>`;
  const generation = next.generation;
  const headers = { 'cache-control': 'no-store', 'x-verdict-generation': generation, 'content-type': 'text/html' };
  let assetStatus = 404;
  let assetGeneration = generation;
  const proofs = publicationCanaries({ workerOrigin: 'https://fixture.workers.dev' }, { origin: 'https://fixture.vercel.app' },
    { visible: ['/game/fixture', '/developers/fixture'], denied: ['/game/private'], runtime: true,
      changedDocuments: { '/game/fixture': createHash('sha256').update(html).digest('hex') } }, async (target, { method }) => {
      if (new URL(target).pathname === asset) {
        assert.equal(method, 'HEAD');
        return new Response(null, { status: assetStatus, headers: { 'x-verdict-generation': assetGeneration } });
      }
      return new Response(method === 'GET' ? html : null, { headers });
    });
  assert.equal(await proofs.checkVisible(next), false);
  assetStatus = 200;
  assetGeneration = '9'.repeat(64);
  assert.equal(await proofs.checkVisible(next), false);
  assetGeneration = generation;
  assert.equal(await proofs.checkVisible(next), true);
});

test("expiry-only preparation accepts the combined sitemap package and refuses changed bytes", async () => {
  const directory = mkdtempSync(join(tmpdir(), "vp-renewal-assets-"));
  const sitemap = "<urlset/>";
  const sitemapSha256 = createHash("sha256").update(sitemap).digest("hex");
  const file = join(directory, "sitemap-catalogue.xml");
  writeFileSync(file, sitemap);
  const hashes = { "sitemap-catalogue.xml": sitemapSha256 };
  const release = { ...next, assetSha256: migrationDigest(hashes), sitemapSha256 };
  const input = { kind: "renewal", release, active: { ...release, expiresAt: next.expiresAt - 1000 }, directory, hashes,
    settings: { name: "verdictgames-offline-scoped-preview", assets: { run_worker_first: true, binding: "ASSETS", directory } } };
  const prepared = await prepareHostedPublicationArtifacts(input);
  assert.equal(prepared.inspectedAssets, 1);
  assert.equal(prepared.settings.vars.PUBLICATION_SITEMAP_SHA256, sitemapSha256);
  writeFileSync(file, "<urlset>drift</urlset>");
  await assert.rejects(prepareHostedPublicationArtifacts(input), /asset changed/);
});
test('the reservation client distinguishes explicit daily exhaustion from generic errors', async () => {
  const reserve = (status, headers = {}) => createPublicationProjectionReservation(
    'https://worker.example.workers.dev', 'a'.repeat(64), 'b'.repeat(64),
    { slug: 'reviewed-game', active: 'c'.repeat(64), successor: 'd'.repeat(64) },
    async () => new Response(null, { status, headers }),
  )();
  const reason = { 'x-verdict-publication-admission': 'daily-limit', 'cache-control': 'private, no-store' };
  assert.equal(await reserve(204), true);
  assert.equal(await reserve(429, reason), 'daily-limit');
  assert.equal(await reserve(503, reason), false);
  assert.equal(await reserve(429), false);
  assert.equal(await reserve(429, { ...reason, 'cache-control': 'public' }), false);
});


test("serving cutover suspends the old certificate before swapping and publishes only after readback", async t => {
  const fx = fixture(t, "generation", false, false, true);
  fx.live.noServingBudget = true;
  assert.equal((await fx.run()).outcome, 'serving-cutover-quota-deferred');
  assert.equal(fx.live.sends, 0);
  fx.live.noServingBudget = false;
  assert.equal((await fx.run()).outcome, 'accepted');
  assert.deepEqual(fx.servingEvents, ['suspend', 'forward', 'certificate', 'archive']);
  assert.equal(fx.live.worker, fx.candidate.successor.workerVersion);
  assert.equal((await fx.run()).outcome, 'already-accepted');
});

test("serving cutover never reopens the old certificate after the tables could have changed", async t => {
  const fx = fixture(t, "generation", false, false, true);
  fx.live.lostServingResponse = true;
  const result = await fx.run();
  assert.equal(result.outcome, 'serving-cutover-rolled-back');
  assert.deepEqual(fx.servingEvents, ['suspend', 'forward', 'reverse', 'certificate', 'archive']);
  assert.equal(fx.live.generation, fx.candidate.servingRollback.release.generation);
  assert.notEqual(fx.live.generation, fx.candidate.active.generation);
  assert.equal((await fx.run()).outcome, 'serving-cutover-rolled-back');
});

test("ordinary serving claims cannot request paired certificate recovery", async t => {
  const fx=fixture(t,"generation",false,false,true);
  const args={recoverOnly:true,resumeCertificate:true,pairedRoutes:{},reconcileUntil:fx.candidate.until};
  await assert.rejects(fx.run(args));
  assert.equal(fx.live.sends,0);
  assert.equal(fx.live.stateChanges,0);
});

test("serving recovery completes the exact successor after an ambiguous certificate attempt", async t => {
  const fx = fixture(t, "generation", false, false, true);
  fx.live.unknownActivationResponse = true;
  await assert.rejects(fx.run(), /certificate response unknown/);
  assert.deepEqual(fx.servingEvents, ['suspend', 'forward']);
  assert.equal(fx.live.manifest, 'serving-cutover:' + fx.candidate.successor.generation);
  fx.live.unknownActivationResponse = false;
  fx.advance(121_000);
  assert.equal((await fx.run()).outcome, 'reconciled');
  assert.deepEqual(fx.servingEvents, ['suspend', 'forward', 'certificate', 'archive']);
  assert.equal(fx.live.sends, 1);
});

test("interrupted serving rollback can acknowledge the distinct certificate after the response is lost", async t => {
  const fx = fixture(t, "generation", false, false, true);
  fx.live.lostSuspension = true;
  fx.live.activationResponseLost = true;
  await assert.rejects(fx.run(), /lost after commit/);
  assert.equal(fx.live.generation, fx.candidate.servingRollback.release.generation);
  fx.live.activationResponseLost = false;
  assert.equal((await fx.run()).outcome, 'serving-cutover-rolled-back');
  assert.deepEqual(fx.servingEvents, ['suspend', 'reverse', 'certificate', 'archive']);
});

test('idle UTC metering can issue only one read and never grants capacity on an empty bucket', async () => {
  const instant = Date.parse('2026-12-17T01:13:00Z');
  let daily = [], errors = [], calls = 0, observed = instant, subscriptions = [];
  const send = async (url, options) => {
    if (url.endsWith('/subscriptions')) return Response.json({success:true, result:subscriptions});
    if (url.endsWith('/graphql')) return Response.json({errors,data:{viewer:{accounts:[{daily}]}}},
      {headers:{date:new Date(observed).toUTCString()}});
    calls++;
    assert.equal(options.headers.Authorization, 'Bearer restricted');
    assert.equal(options.redirect, 'manual');
    assert.deepEqual(JSON.parse(options.body),{sql:'SELECT 1 AS probe FROM visibility_epoch LIMIT 1', params:[]});
    return Response.json({success:true,result:[{success:true,results:[{probe:1}],meta:{rows_read:1,rows_written:0}}]});
  };
  const args={accountId:'a'.repeat(32),analyticsToken:'analytics',billingToken:'billing',
    otherSubscriptionIds:[],send,clock:()=>instant};
  const scheduled={...args,idleDayProbe:{databaseId:'00000000-0000-4000-8000-000000000001',readToken:'restricted'}};
  await assert.rejects(readPublicationQuota(args));
  observed-=120000;
  await assert.rejects(readPublicationQuota(scheduled));
  observed=instant;
  errors=[{message:'partial'}];
  await assert.rejects(readPublicationQuota(scheduled));
  errors=[];
  subscriptions=[{state:'Paid',price:5,rate_plan:{id:'workers-paid'}}];
  await assert.rejects(readPublicationQuota(scheduled));
  subscriptions=[];
  assert.equal(calls,0);
  await assert.rejects(readPublicationQuota(scheduled),/Waiting for account analytics/);
  assert.equal(calls,1);
  daily=[{dimensions:{date:'2026-12-16'},sum:{rowsRead:1,rowsWritten:0}}];
  await assert.rejects(readPublicationQuota(scheduled));
  daily=[{dimensions:{date:'2026-12-17'},sum:{rowsRead:4000000,rowsWritten:0}}];
  await assert.rejects(readPublicationQuota(scheduled));
  daily=[{dimensions:{date:'2026-12-17'},sum:{rowsRead:1,rowsWritten:0}}];
  assert.equal((await readPublicationQuota(scheduled)).rowsRead,1);
  assert.equal(calls,1);
});

function stageFixtureWorker(fx, successor) {
  const { generation, expiresAt } = successor;
  const visibilityDatabaseId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  fx.cloud.readVersion = async () => ({ resources: {
    script: { etag: successor.workerContentEtag, handlers: ['fetch'] },
    script_runtime: { assets: { raw_run_worker_first: true, serve_directly: false } },
    bindings: [
      ...Object.entries({ PUBLIC_CATALOGUE_GENERATION: generation, PUBLICATION_ASSET_SHA256: successor.assetSha256,
        PUBLICATION_SITEMAP_SHA256: successor.sitemapSha256, PUBLICATION_EXPIRES_AT: String(expiresAt),
        PUBLICATION_WORKER_FIRST: '1' }).map(([name, text]) => ({ name, text, type: 'plain_text' })),
      { name: 'VISIBILITY', type: 'd1', id: visibilityDatabaseId }, { name: 'ASSETS', type: 'assets' },
    ],
  } });
  return visibilityDatabaseId;
}

test("expired serving handoff cannot overwrite a changed or removed queue during admission", async t => {
  for (const change of ["unchanged", "deleted", "drift", "epoch"]) {
    const fx = fixture(t, "generation", true);
    const previous = fx.database.prepare("SELECT * FROM hosted_publication_candidate").get();
    const candidate = { ...fx.candidate, retireExpiredServing: previous.candidate_sha256,
      scopedWithdrawalRecovery: fx.candidate.successor };
    const id = migrationDigest(candidate);
    const body = JSON.stringify(candidate);
    const envelope = { body, signature: publicationSignature(body, fx.key) };
    const visibilityDatabaseId = stageFixtureWorker(fx, candidate.successor);
    const enqueue = () => enqueueHostedPublication({ candidate, id, envelope, expectedPrevious: previous.signature,
      control: fx.control, cloud: fx.cloud, config: { visibilityDatabaseId }, now: fx.clock,
      hold: async request => {
        const permit = await fx.hold(request);
        if (change === "epoch") fx.database.exec("UPDATE visibility_epoch SET epoch=epoch+1");
        if (change === "deleted") fx.database.exec("DELETE FROM hosted_publication_candidate");
        if (change === "drift") fx.database.prepare("UPDATE hosted_publication_candidate SET candidate_sha256=?").run("0".repeat(64));
        return permit;
      } });
    if (change === "unchanged") assert.equal((await enqueue()).outcome, "queued");
    else await assert.rejects(enqueue(), /queue changed/);
  }
});

test('paired rollover waits once only for valid empty telemetry and rechecks billing', async () => {
  for (const mode of ['filled','empty','billing','partial','late','old']) {
    let now=Date.parse('2026-12-21T00:01:30Z')+(mode==='late'?600000:0);
    let calls=0, waits=0;
    const send=async url=>{
      if(url.endsWith('/subscriptions')){
        calls++;
        return Response.json({success:true,result:mode==='billing'&&waits?[{state:'Paid',price:5,rate_plan:{id:'workers-paid'}}]:[]});
      }
      assert.ok(url.endsWith('/graphql'));
      const daily=waits&&mode!=='empty'?[{dimensions:{date:'2026-12-21'},sum:{rowsRead:22,rowsWritten:0}}]:[];
      return Response.json({errors:mode==='partial'?[{}]:[],data:{viewer:{accounts:[{daily}]}}},
        {headers:{date:new Date(now-(mode==='old'?90000:0)).toUTCString()}});
    };
    const pending=readPublicationQuota({accountId:'a'.repeat(32),analyticsToken:'analytics',billingToken:'billing',
      otherSubscriptionIds:[],send,clock:()=>now,waitForRollover:async ms=>{assert.equal(ms,90000);waits++;now+=ms;}});
    if(mode==='filled')assert.equal((await pending).rowsRead,22);
    else await assert.rejects(pending);
    assert.equal(waits,['partial','late','old'].includes(mode)?0:1);
    assert.equal(calls,1+waits);
  }
});
