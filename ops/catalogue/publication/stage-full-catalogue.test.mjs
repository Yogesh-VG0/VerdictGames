import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { projectCurrentPublicGame } from "../database/public-catalogue-projection.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { fullCatalogueStageSchema, installFullCatalogueStage, planFullCatalogueStage, readFullCatalogueStage, runFullCatalogueStaging,
  restrictedStageWindow, stageRestrictedSource, stageFullCatalogueBatch, verifyRecoveredSource, verifyFullCatalogueStageReceipt } from "./stage-full-catalogue.mjs";

function sealedFixture(count) {
  const games = Array.from({ length: count }, (_, index) => {
    const suffix = String(index).padStart(12, "0");
    return projectCurrentPublicGame({ id: "00000000-0000-4000-8000-" + suffix,
      slug: "game-" + suffix, title: "Game " + suffix, is_adult: false });
  });
  const players = games.slice(-2).reverse().map((game, index) => ({
    game_id: game.id, player_count: index, recorded_at: "2026-12-10T17:00:00.123456Z",
  }));
  const projection = { schemaVersion: 1, before: "1234", games, players,
    mobile: [{ game_id: games[0].id, store: "app_store", is_verified: true }] };
  const projectionDigest = migrationDigest(projection);
  return { projection, source: { kind: "frozen-projection", complete: true, projectionSha256: projectionDigest,
    controlsSha256: "a".repeat(64) },
  d1Receipt: { before: projection.before, projectionDigest,
    visibleIdentitySha256: migrationDigest(games.map(({ id, slug }) => [id, slug]).sort()) } };
}

function sqliteAdapter(sqlite) {
  let loseReply = false;
  return {
    loseNextReply() { loseReply = true; },
    prepare(sql) {
      return { bind(...params) {
        const query = sqlite.prepare(sql);
        return { async all() { return { success: true, results: query.all(...params) }; },
          async first() { return query.get(...params) ?? null; }, write() { query.run(...params); } };
      } };
    },
    async batch(statements) {
      sqlite.exec("BEGIN");
      try {
        for (const statement of statements) statement.write();
        sqlite.exec("COMMIT");
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
      if (loseReply) {
        loseReply = false;
        throw Error("Fixture lost a committed response");
      }
      return statements.map(() => ({ success: true, meta: { rows_written: 1 } }));
    },
  };
}

const grant = async requested => ({ ...requested, rows: requested.writes, deadline: Infinity });

test("stages 8,341 exact projections across bounded resumptions without touching live player data", async () => {
  using sqlite = new DatabaseSync(":memory:");
  for (const sql of fullCatalogueStageSchema) sqlite.exec(sql);
  sqlite.exec("CREATE TABLE hosted_player_latest (count INTEGER); INSERT INTO hosted_player_latest VALUES (145)");
  const db = sqliteAdapter(sqlite);
  const fixture = sealedFixture(8_341);
  const plan = planFullCatalogueStage(fixture);
  assert.ok(plan.batches.length > 80);
  const blocked = await runFullCatalogueStaging({ db, plan, hold: async () => null });
  assert.equal(blocked.outcome, "quota-deferred");
  assert.equal(blocked.staged, 0);
  db.loseNextReply();
  const first = await runFullCatalogueStaging({ db, plan, hold: grant, limit: 1 });
  assert.equal(first.staged, 1);
  assert.equal(await stageFullCatalogueBatch(db, plan.receipt, 0, plan.batches[0],
    async () => assert.fail("An acknowledged batch needs no new hold")), "already-staged");
  await assert.rejects(readFullCatalogueStage(db, plan.receipt), /incomplete/);
  let result = first;
  while (result.outcome === "checkpointed") result = await runFullCatalogueStaging({ db, plan, hold: grant, limit: 24 });
  assert.equal(result.outcome, "verified-stage");
  assert.equal(result.staged, plan.batches.length);
  assert.equal(sqlite.prepare("SELECT count FROM hosted_player_latest").get().count, 145);
  assert.equal(migrationDigest(await readFullCatalogueStage(db, plan.receipt)), migrationDigest(fixture.projection));
  const manifest = { fullCatalogueStage: plan.receipt.stage, sourceDigest: plan.receipt.projectionSha256,
    visibleIdentitySha256: plan.receipt.visibleIdentitySha256 };
  assert.deepEqual(await verifyFullCatalogueStageReceipt(db, manifest, fixture.source), plan.receipt);
  await assert.rejects(verifyFullCatalogueStageReceipt(db, manifest, { ...fixture.source, controlsSha256: "b".repeat(64) }),
    /does not match/);
});

test("altered payloads and corrupt hosted readback fail closed", async () => {
  using sqlite = new DatabaseSync(":memory:");
  for (const sql of fullCatalogueStageSchema) sqlite.exec(sql);
  const db = sqliteAdapter(sqlite);
  const plan = planFullCatalogueStage(sealedFixture(2));
  await assert.rejects(stageFullCatalogueBatch(db, plan.receipt, 0, [[0, "{}"]], grant), /differs/);
  await stageFullCatalogueBatch(db, plan.receipt, 0, plan.batches[0], grant);
  sqlite.prepare("UPDATE full_catalogue_stage_game SET payload=json_set(payload,'$.game.title','Altered') WHERE ordinal=0").run();
  await assert.rejects(readFullCatalogueStage(db, plan.receipt), /differ from sealed source/);
});

test("installs the reviewed schema once under a hold and rejects partial schema", async () => {
  using sqlite = new DatabaseSync(":memory:");
  const db = sqliteAdapter(sqlite);
  await assert.rejects(installFullCatalogueStage(db, async () => null), /allowance/);
  assert.equal((await installFullCatalogueStage(db, grant)).outcome, "stage-schema-installed");
  assert.equal((await installFullCatalogueStage(db, async () => assert.fail("Existing schema needs no new hold"))).outcome,
    "stage-schema-already-installed");
  sqlite.exec("DROP TABLE full_catalogue_stage_game");
  await assert.rejects(installFullCatalogueStage(db, grant), /differs from the reviewed definition/);
});

test("restricted source has an owner-only window and resumes without altering the parent", async () => {
  using sqlite = new DatabaseSync(":memory:");
  for (const sql of fullCatalogueStageSchema) sqlite.exec(sql);
  const db = sqliteAdapter(sqlite);
  const parent = planFullCatalogueStage(sealedFixture(4));
  const plan = planFullCatalogueStage(sealedFixture(541));
  await runFullCatalogueStaging({ db, plan: parent, hold: grant });
  const approval = { stage: plan.receipt.stage, plan: "b".repeat(64), chartDay: "2026-12-17",
    from: 1000, until: 901000, restrictedSource: true };
  const env = { GITHUB_ACTOR_ID: "175027490", GITHUB_EVENT_NAME: "workflow_dispatch",
    CATALOGUE_PUBLISHER_MODE: "stage-serving-catalogue", CATALOGUE_SCOPED_PUBLICATION_HOLD: "true" };
  assert.equal(restrictedStageWindow(approval, env, 1000).stage, plan.receipt.stage);
  for (const time of [999, 781000, 901000]) assert.throws(() => restrictedStageWindow(approval, env, time));
  for (const drift of [{ GITHUB_ACTOR_ID: "0" }, { CATALOGUE_SERVING_STAGE_SLOT: "scheduled" },
    { CATALOGUE_PUBLISHER_MODE: "verify-serving-plan" }, { CATALOGUE_SCOPED_PUBLICATION_HOLD: "false" }])
    assert.throws(() => restrictedStageWindow(approval, { ...env, ...drift }, 1000));
  const opts = { db, plan, approval, deadline: 500000, hold: grant, clock: () => 2000, remaining: () => 150000 };
  await assert.rejects(stageRestrictedSource({ ...opts, approval: { ...approval, stage: parent.receipt.stage } }));
  let now = 2000;
  const stopped = await stageRestrictedSource({ ...opts, clock: () => now,
    hold: async request => { now = 500000; return grant(request); } });
  assert.equal(stopped.outcome, "quota-deferred");
  assert.equal(stopped.staged, 0);
  db.loseNextReply();
  assert.equal((await stageRestrictedSource(opts)).outcome, "verified-stage");
  assert.equal((await stageRestrictedSource({ ...opts, hold: () => assert.fail() })).outcome, "verified-stage");
  assert.equal((await readFullCatalogueStage(db, parent.receipt)).games.length, 4);
});

test("grouped recovery checks the exact prefix, retains old holds and refuses ambiguous replay", async () => {
  using sqlite = new DatabaseSync(":memory:");
  for (const sql of fullCatalogueStageSchema) sqlite.exec(sql);
  const db = sqliteAdapter(sqlite);
  const plan = planFullCatalogueStage(sealedFixture(150));
  const first = await runFullCatalogueStaging({ db, plan, hold: grant, limit: 2 });
  assert.equal(first.staged, 2);
  await assert.rejects(verifyRecoveredSource(db, plan.receipt), /not certified/);
  const opts = { db, plan, deadline: 400000, clock: () => 1, remaining: () => 200000,
    approval: { stage: plan.receipt.stage, resumeAt: 2, until: 600000 }, hold: grant };
  await assert.rejects(stageRestrictedSource({ ...opts, approval: { ...opts.approval, resumeAt: 3 } }), /prefix changed/);
  assert.equal((await stageRestrictedSource({ ...opts, hold: async () => null })).outcome, "quota-deferred");
  db.loseNextReply();
  await assert.rejects(stageRestrictedSource(opts), /lost a committed response/);
  await assert.rejects(stageRestrictedSource(opts), /prefix changed/);
  const next = { ...opts, approval: { ...opts.approval, resumeAt: 6 } };
  assert.equal((await stageRestrictedSource(next)).outcome, "verified-stage");
  let reads = 8863;
  const metered = { prepare(sql, limit = 16000) {
    assert.ok(reads + limit <= 32000, "Read reservation must fit after the frozen parent scan");
    return { bind(...args) {
      const statement = db.prepare(sql).bind(...args);
      return {
        async first() { reads++; return statement.first(); },
        async all() { const page = await statement.all(); reads += page.results.length; return page; },
      };
    } };
  } };
  // Model the tail of a production-sized replacement even with a small fixture.
  reads += 8745 - plan.receipt.games - plan.receipt.batchesSha256.length;
  assert.equal(migrationDigest(await verifyRecoveredSource(metered, plan.receipt)), plan.receipt.projectionSha256);
  sqlite.prepare("INSERT INTO full_catalogue_stage_game VALUES (?,?,?)").run(plan.receipt.stage, plan.receipt.games, "{}");
  await assert.rejects(verifyRecoveredSource(db, plan.receipt), /extra rows/);
  sqlite.prepare("DELETE FROM full_catalogue_stage_game WHERE ordinal=?").run(plan.receipt.games);
  sqlite.exec("UPDATE full_catalogue_stage_game SET payload=json_set(payload,'$.game.title','drift') WHERE ordinal=0");
  await assert.rejects(verifyRecoveredSource(db, plan.receipt), /bytes differ/);
  sqlite.exec("UPDATE full_catalogue_stage_receipt SET receipt='{}'");
  await assert.rejects(verifyRecoveredSource(db, plan.receipt), /receipt changed/);
});
