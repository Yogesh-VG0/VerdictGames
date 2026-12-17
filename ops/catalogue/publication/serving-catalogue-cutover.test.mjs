import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { schema, insertRankIndex } from "../database/catalogue-d1.mjs";
import { searchSourceSchema } from "../database/search-source-index.mjs";
import { servingCandidateSchema } from "./prepare-serving-catalogue.mjs";
import { createWithdrawalLedger, visibilityPermitsServing } from "../database/withdrawal-ledger.mjs";
import { hostedPublicationSchema } from "./hosted-publication.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { archiveServingSuspension, readServingCutoverState, reserveServingCutover, suspendServingCertificate,
  switchServingCutover, verifyServingCutoverReceipt } from "./serving-catalogue-cutover.mjs";

function fixture(t) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  const binding = { stage: "a".repeat(64), plan: "b".repeat(64), generation: "c".repeat(64) };
  for (const ddl of [...schema, insertRankIndex, ...searchSourceSchema, ...servingCandidateSchema]) sqlite.exec(ddl);
  sqlite.exec(`CREATE TABLE next_catalogue_verified (
  digest TEXT PRIMARY KEY, stage TEXT NOT NULL, receipt TEXT NOT NULL) WITHOUT ROWID`);
  sqlite.prepare("INSERT INTO next_catalogue_plan VALUES (1,?)").run(binding.plan);
  sqlite.prepare("INSERT INTO next_catalogue_verified VALUES (?,?,?)").run(binding.plan, binding.stage, "{}");
  sqlite.exec("CREATE TABLE hosted_player_latest (count INTEGER); INSERT INTO hosted_player_latest VALUES (47)");
  for (const [table, title] of [["game", "incumbent"], ["next_catalogue_game", "successor"]]) {
    sqlite.prepare(`INSERT INTO ${table} VALUES (?,?,?,?,?,?,?,?,?,?)`).run(title, title, title, title, "", "", 1, "{}", "{}", "[]");
  }
  sqlite.exec("INSERT INTO search_text(rowid,title,shorts) VALUES (1,'incumbent','|all|')");
  sqlite.exec("INSERT INTO next_catalogue_search_text(rowid,title,shorts) VALUES (1,'successor','|all|')");
  const state = { loseReply: false, stopInside: false, transactions: 0 };
  const db = {
    prepare(sql) {
      return { bind(...args) {
        return {
          first: () => sqlite.prepare(sql).get(...args) ?? null,
          all: () => ({ results: sqlite.prepare(sql).all(...args) }),
          execute() {
            const q = sqlite.prepare(sql);
            if (q.columns().length) {
              q.all(...args);
              return { success: true, meta: { rows_written: 0 } };
            }
            return { success: true, meta: { rows_written: Number(q.run(...args).changes) } };
          },
        };
      } };
    },
    async batch(ops) {
      state.transactions++;
      sqlite.exec("BEGIN IMMEDIATE");
      let results;
      try {
        results = ops.map((op, i) => {
          if (state.stopInside && i === 5) throw new Error("interrupted inside batch");
          return op.execute();
        });
        sqlite.exec("COMMIT");
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
      if (state.loseReply) throw new Error("commit reply lost");
      return results;
    },
  };
  const permit = () => reserveServingCutover(binding,
    async request => ({ ...request, rows: request.writes, deadline: Date.now() + 600_000 }));
  return { sqlite, binding, state, db, permit };
}

const admit = async () => {};

test("serving swap is atomic, keeps the player overlay and safely reconciles a lost response", async t => {
  const { sqlite, binding, state, db, permit: reserve } = fixture(t);
  const permit = await reserve();
  state.stopInside = true;
  await assert.rejects(switchServingCutover(db, binding, "activate", permit, { admit }), /interrupted inside batch/);
  assert.equal(await readServingCutoverState(db, binding), "staged");
  assert.equal(sqlite.prepare("SELECT id FROM game").get().id, "incumbent");

  state.stopInside = false;
  state.loseReply = true;
  assert.deepEqual(await switchServingCutover(db, binding, "activate", permit, { admit }), { state: "active", reconciled: true });
  assert.equal(sqlite.prepare("SELECT id FROM game").get().id, "successor");
  assert.equal(sqlite.prepare("SELECT rowid FROM search_text WHERE search_text MATCH 'successor'").get().rowid, 1);
  assert.equal(sqlite.prepare("SELECT count FROM hosted_player_latest").get().count, 47);
  await assert.rejects(readServingCutoverState(db, { ...binding, generation: "d".repeat(64) }), /Another signed/);

  assert.deepEqual(await switchServingCutover(db, binding, "rollback", permit, { admit }), { state: "rolled-back", reconciled: true });
  assert.equal(sqlite.prepare("SELECT id FROM game").get().id, "incumbent");
  assert.equal(sqlite.prepare("SELECT rowid FROM search_text WHERE search_text MATCH 'incumbent'").get().rowid, 1);
  await assert.rejects(switchServingCutover(db, binding, "activate", permit, { admit }), /already reversed/);
  assert.equal((await switchServingCutover(db, binding, "rollback", permit, { admit })).writes, 0);
  assert.equal(state.transactions, 3);
});

test("signed rollback cancels a delayed forward swap even before any tables move", async t => {
  const { db, binding, state, permit: reserve } = fixture(t);
  const permit = await reserve();
  await assert.rejects(switchServingCutover(db, binding, "activate", { ...permit, deadline: 0 }, { admit }), /expired/);
  assert.equal(state.transactions, 0);
  assert.equal((await switchServingCutover(db, binding, "rollback", permit, { admit })).state, "rolled-back");
  await assert.rejects(switchServingCutover(db, binding, "activate", permit, { admit }), /already reversed/);
  assert.equal(state.transactions, 1);
});


for (const reconciled of [false, true]) test(
  `the visibility fence survives activation and rollback ${reconciled ? "with a reconciled withdrawal" : "at the original cutoff"}`, async t => {
  const { sqlite, db } = fixture(t);
  for (const sql of hostedPublicationSchema) sqlite.exec(sql);
  for (const file of ["withdrawal-ledger.sql", "source-mutation-barrier.sql", "source-mutation-visibility.sql"])
    sqlite.exec(readFileSync(new URL("../database/" + file, import.meta.url), "utf8"));
  sqlite.exec(`CREATE TABLE full_catalogue_stage_receipt (stage TEXT PRIMARY KEY, receipt TEXT NOT NULL)`);
  const digest = value => value.repeat(64);
  const cutoff = "50";
  const descriptor = { kind: "full-catalogue-stage-v1", schemaVersion: 1, before: cutoff, games: 1,
    players: 0, mobile: 0, sourceControlsSha256: digest("a"), projectionSha256: digest("b"),
    visibleIdentitySha256: digest("c"), batchesSha256: [digest("d")] };
  const stage = migrationDigest(descriptor), servingPlan = digest("b");
  const sealed = { before: cutoff, projectionDigest: descriptor.projectionSha256,
    visibleIdentitySha256: descriptor.visibleIdentitySha256, servingPlanSha256: servingPlan };
  sqlite.prepare("UPDATE next_catalogue_verified SET stage=?,receipt=? WHERE digest=?").run(stage, JSON.stringify(sealed), servingPlan);
  sqlite.prepare("INSERT INTO full_catalogue_stage_receipt VALUES (?,?)").run(stage, JSON.stringify({ ...descriptor, stage }));
  const manifest = { fullCatalogueStage: stage, servingPlanSha256: servingPlan, servingStaticCheckpointSha256: digest("e"),
    sourceDigest: descriptor.projectionSha256, visibleIdentitySha256: descriptor.visibleIdentitySha256,
    artifacts: { d1: migrationDigest(sealed) }, tombstonesSha256: digest("e") };
  const commandId = "12345678-1234-4234-8234-123456789abc";
  const gameId = "22222222-2222-4222-8222-222222222222";
  if (reconciled) {
    sqlite.prepare("INSERT INTO source_mutation_barrier(command_id,intent_sha256) VALUES (?,?)").run(commandId, digest("8"));
    sqlite.prepare(`UPDATE source_mutation_barrier SET outcome='committed',source_xid='50',receipt_sha256=?,
      deleted_games_json='[]',hidden_games_json=? WHERE command_id=?`).run(digest("9"), JSON.stringify([gameId]), commandId);
    manifest.servingSourceWithdrawal = { commandId, gameIds: [gameId], before: cutoff, sourceXid: "50",
      intentSha256: digest("8"), receiptSha256: digest("9"), sealedControlsSha256: descriptor.sourceControlsSha256,
      currentControlsSha256: digest("5") };
  }
  const active = { generation: digest("f"), workerVersion: "11111111-1111-4111-8111-111111111111",
    epoch: reconciled ? 2 : 0, assetSha256: digest("1"), sitemapSha256: digest("2"), projectionSha256: digest("3"), routingVersion: "dpl_fixture" };
  const successor = { ...active, generation: migrationDigest(manifest), workerVersion: "22222222-2222-4222-8222-222222222222",
    sourceControlsSha256: manifest.servingSourceWithdrawal?.currentControlsSha256 ?? descriptor.sourceControlsSha256 };
  const rollbackManifest = { servingRollbackOf: successor.generation, sourceDigest: active.projectionSha256,
    epoch: active.epoch, expiresAt: Date.now() + 120_000, tombstonesSha256: manifest.tombstonesSha256,
    artifacts: { static: active.assetSha256 } };
  const release = { ...active, generation: migrationDigest(rollbackManifest), workerVersion: "33333333-3333-4333-8333-333333333333",
    workerContentEtag: digest("4"), sourceControlsSha256: successor.sourceControlsSha256, expiresAt: rollbackManifest.expiresAt };
  const candidate = { kind: "generation", plan: { manifest, expectedActive: active.generation },
    active, successor, until: Date.now() + 60_000, canaries: { runtime: true }, denied: reconciled ? [gameId] : [],
    source: { kind: "frozen-projection", complete: true, controlsSha256: successor.sourceControlsSha256,
      projectionSha256: descriptor.projectionSha256 }, servingRollback: { release, manifest: rollbackManifest } };
  sqlite.prepare("UPDATE visibility_epoch SET active_generation=? WHERE slot=1").run(active.generation);
  sqlite.prepare("INSERT INTO visibility_certificate VALUES (?,?,?)").run(active.generation, active.generation, active.epoch);
  const id = migrationDigest(candidate), when = new Date().toISOString();
  sqlite.prepare(`INSERT INTO hosted_publication_transition(predecessor,target,candidate_sha256,claim_utc)
    VALUES (?,?,?,?)`).run(active.workerVersion, successor.workerVersion, id, when);
  await assert.rejects(suspendServingCertificate(db, candidate), /could not be suspended/);
  sqlite.prepare(`INSERT INTO hosted_publication_transition_event(predecessor,claim_utc,target,candidate_sha256,event,observed_utc)
    VALUES (?,?,?,?,'promotion-intent',?)`).run(active.workerVersion, when, successor.workerVersion, id, when);
  if (reconciled) {
    const rejectSource = () => assert.rejects(verifyServingCutoverReceipt(db, db, candidate), /Source mutations have advanced/);
    const setReceipt = hash => sqlite.prepare("UPDATE source_mutation_barrier SET receipt_sha256=? WHERE command_id=?")
      .run(hash, commandId);
    setReceipt(digest("7"));
    await rejectSource();
    setReceipt(digest("9"));
    sqlite.prepare("DELETE FROM source_hidden_game WHERE game_id=?").run(gameId);
    await rejectSource();
    sqlite.prepare("INSERT INTO source_hidden_game VALUES (?,?)").run(gameId, commandId);
    sqlite.prepare("INSERT INTO next_catalogue_game VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run(gameId, "withdrawn", "withdrawn", "withdrawn", "", "", 2, "{}", "{}", "[]");
    await assert.rejects(verifyServingCutoverReceipt(db, db, candidate), /present in the sealed/);
    sqlite.prepare("DELETE FROM next_catalogue_game WHERE id=?").run(gameId);
    // Hold the epoch fixed to exercise commit coverage independently of the epoch fence.
    sqlite.exec("SAVEPOINT competing");
    sqlite.prepare("INSERT INTO source_mutation_barrier(command_id,intent_sha256) VALUES (?,?)").run("competing", digest("7"));
    sqlite.prepare(`UPDATE source_mutation_barrier SET outcome='committed',source_xid=?,receipt_sha256=?,
      deleted_games_json='[]' WHERE command_id='competing'`).run("50", digest("6"));
    sqlite.prepare("UPDATE visibility_epoch SET epoch=? WHERE slot=1").run(active.epoch);
    await rejectSource();
    sqlite.prepare("UPDATE source_mutation_barrier SET source_xid='100' WHERE command_id='competing'").run();
    await rejectSource();
    sqlite.prepare("UPDATE source_mutation_barrier SET source_xid='9' WHERE command_id='competing'").run();
    await verifyServingCutoverReceipt(db, db, candidate);
    sqlite.exec("ROLLBACK TO competing; RELEASE competing");
  }
  const binding = await verifyServingCutoverReceipt(db, db, candidate);
  assert.equal(await visibilityPermitsServing(db, active.generation, active.generation), true);
  await suspendServingCertificate(db, candidate);
  assert.equal(await visibilityPermitsServing(db, active.generation, active.generation), false);
  const hold = async request => ({ ...request, rows: request.writes, deadline: Date.now() + 90_000 });
  const permit = await reserveServingCutover(binding, hold);
  await switchServingCutover(db, binding, "activate", permit, { admit });
  await verifyServingCutoverReceipt(db, db, candidate);
  await switchServingCutover(db, binding, "rollback", permit, { admit });
  assert.equal(await visibilityPermitsServing(db, active.generation, active.generation), false);
  await createWithdrawalLedger(db).activate(release.generation, release.generation, active.epoch, active.generation);
  await archiveServingSuspension(db, candidate, release, hold);
  assert.equal(await visibilityPermitsServing(db, active.generation, active.generation), false);
  assert.equal(await visibilityPermitsServing(db, release.generation, release.generation), true);
  assert.equal(sqlite.prepare("SELECT manifest_sha256 FROM visibility_certificate WHERE generation=?").get(active.generation).manifest_sha256,
    active.generation);
  sqlite.prepare("INSERT INTO source_mutation_barrier(command_id,intent_sha256) VALUES (?,?)").run("fixture", digest("7"));
  await assert.rejects(verifyServingCutoverReceipt(db, db, candidate), /Source mutations have advanced/);
});

test('a second withdrawal must preserve all earlier denies and account for every committed mutation', async t => {
  const { verifyServingSourceReconciliation } = await import('./serving-catalogue-cutover.mjs');
  const { sqlite, db } = fixture(t);
  for (const file of ['withdrawal-ledger.sql','source-mutation-barrier.sql','source-mutation-visibility.sql'])
    sqlite.exec(readFileSync(new URL('../database/' + file, import.meta.url),'utf8'));
  const ids = Array.from({ length:8 }, (_,i) => '99111111-1111-4111-8111-11111111111'+i);
  const commit = (n,hidden) => {
    const commandId='12345678-1234-4234-8234-123456789ab'+n;
    const intentSha256=migrationDigest(['intent',hidden]), receiptSha256=migrationDigest(['receipt',hidden]);
    const sourceXid=String(50+n);
    sqlite.prepare('INSERT INTO source_mutation_barrier(command_id,intent_sha256) VALUES (?,?)').run(commandId,intentSha256);
    sqlite.prepare("UPDATE source_mutation_barrier SET outcome='committed',source_xid=?,receipt_sha256=?,deleted_games_json='[]',hidden_games_json=? WHERE command_id=?")
      .run(sourceXid,receiptSha256,JSON.stringify(hidden),commandId);
    return {commandId,intentSha256,receiptSha256,sourceXid,before:'50',sealedControlsSha256:'a'.repeat(64),gameIds:hidden};
  };
  const first = {...commit(1,ids.slice(0,6)),currentControlsSha256:'b'.repeat(64)};
  const both = {...commit(2,[ids[6]]),gameIds:ids.slice(0,7),priorSettlement:first,
    intermediateControlsSha256:first.currentControlsSha256,currentControlsSha256:'c'.repeat(64)};
  const verify = (proof,denied=both.gameIds) => verifyServingSourceReconciliation(db,{
    denied,plan:{manifest:{servingSourceWithdrawal:proof}},successor:sqlite.prepare('SELECT epoch FROM visibility_epoch').get()
  },'50');
  assert.equal(await verify(both),true);
  assert.equal(await verify(first),false);
  assert.equal(await verify(both,first.gameIds),false);
  assert.equal(await verify({...both,intermediateControlsSha256:'d'.repeat(64)}),false);
  assert.equal(await verify({...both,priorSettlement:{...first,sourceXid:both.sourceXid}}),false);
  assert.equal(await verify({...both,priorSettlement:{...first,receiptSha256:'f'.repeat(64)}}),false);
  assert.equal(await verify({...both,gameIds:ids.slice(1)}),false);
  commit(3,[ids[7]]);
  assert.equal(await verify(both),false);
});
