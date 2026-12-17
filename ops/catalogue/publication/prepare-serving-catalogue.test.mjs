import { searchSourceSchema, searchSourceInsert } from "../database/search-source-index.mjs";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { projectCurrentPublicGame } from "../database/public-catalogue-projection.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { deriveRestrictedServingPlan, validateServingChartDay, servingVerificationReadLimit, installServingCatalogueStage, prepareServingCatalogue, readServingCatalogueCompletion, runServingCatalogueStaging, sealServingCatalogueCompletion, servingCatalogueSwap,
  stageServingCatalogueBatch, verifyServingCatalogueStage } from "./prepare-serving-catalogue.mjs";
import { planFullCatalogueStage, restrictFrozenStage } from "./stage-full-catalogue.mjs";

function fixture(count, ranked = false) {
  const games = Array.from({ length: count }, (_, index) => {
    const suffix = String(index).padStart(12, "0");
    return projectCurrentPublicGame({
      id: "00000000-0000-4000-8000-" + suffix,
      title: "Sealed game " + index,
      slug: "sealed-game-" + index,
      developer: "Developer",
      publisher: "Publisher",
      genres: ["Adventure"],
      tags: [],
      platforms: ["PC"],
      is_adult: false,
      ...(ranked && { explore_primary_safe: true, cover_image: 'https://example.org/poster.jpg',
        review_count: 500, verdict_score: 90, release_date: '2020-01-01', release_status: 'released',
        is_provisional: false }),
    });
  });
  const players = [{ game_id: games[1].id, player_count: 0, recorded_at: "2026-12-11T00:00:00Z" }];
  const projection = { schemaVersion: 1, before: "124", games, players, mobile: [] };
  const source = { kind: "frozen-projection", complete: true, controlsSha256: "a".repeat(64),
    projectionSha256: migrationDigest(projection) };
  const d1Receipt = { before: projection.before, projectionDigest: source.projectionSha256,
    visibleIdentitySha256: migrationDigest(games.map(({ id, slug }) => [id, slug]).sort()) };
  return { stage: planFullCatalogueStage({ source, projection, d1Receipt }), d1Receipt, games, players };
}

test("serving preparation matches the sealed projection, including a zero observation", () => {
  const { stage, d1Receipt, games, players } = fixture(8_341);
  const prepared = prepareServingCatalogue(stage, stage.receipt.stage);
  assert.deepEqual(prepared.d1Receipt, d1Receipt);
  assert.equal(prepared.counts.game, 8_341);
  assert.equal(prepared.counts.game_search, 8_341);
  assert.equal(prepared.counts.search_source, 8_341);
  assert.equal(prepared.counts.search_text, 8_341);
  assert.ok(prepared.batches.every(batch => batch.length <= 32 && Buffer.byteLength(JSON.stringify(batch)) <= 256_000));
  assert.deepEqual(prepared.batchesSha256, prepared.batches.map(migrationDigest));
  const activity = prepared.batches.flat().find(([table, row]) => table === "game" && row[0] === games[1].id);
  assert.deepEqual(JSON.parse(activity[1][8]).player_history, [[players[0].recorded_at, 0]]);
  assert.throws(() => prepareServingCatalogue(stage, "b".repeat(64)), /verified stage ID/);
  const changed = structuredClone(stage);
  changed.batches.at(-1)[0][1] = "{}";
  assert.throws(() => prepareServingCatalogue(changed, stage.receipt.stage), /batch digest differs/);
});

test("chart days require discovery, full rankings and separate approval even for unchanged membership", () => {
  for (const day of [null, '', '2026-02-29', '2027-01-01'])
    assert.throws(() => validateServingChartDay(day, true, '2026-12-14'), /Chart day/);
  const short = fixture(249, true).stage;
  assert.throws(() => prepareServingCatalogue(short, short.receipt.stage, undefined, '2020-01-02'), /Chart day/);
  assert.throws(() => prepareServingCatalogue(short, short.receipt.stage, new Map(), '2020-01-02'), /verdict-250/);
  const { stage } = fixture(250, true);
  const plan = day => prepareServingCatalogue(stage, stage.receipt.stage, new Map(), day);
  const first = plan('2020-01-02');
  const second = plan('2020-01-03');
  assert.deepEqual(first.batchesSha256, second.batchesSha256);
  assert.notEqual(first.servingPlanSha256, second.servingPlanSha256);
  assert.equal(plan('2020-01-02').servingPlanSha256, first.servingPlanSha256);
  assert.ok(servingVerificationReadLimit(first) < servingVerificationReadLimit({ ...first, chartDay: undefined }));
});

for (const ranked of [false, true]) test("serving batches resume, verify and roll back with charts " + ranked, async () => {
  using sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`CREATE TABLE game(id TEXT PRIMARY KEY);
    CREATE TABLE facet(game_id TEXT REFERENCES game(id));
    CREATE VIRTUAL TABLE game_search USING fts5(title_key);
    CREATE TABLE search_source(ordinal INTEGER PRIMARY KEY);
    CREATE VIRTUAL TABLE search_text USING fts5(title);
    CREATE TABLE hosted_player_latest(game_id TEXT, player_count INTEGER);
    INSERT INTO game VALUES ('old');
    INSERT INTO facet VALUES ('old');
    INSERT INTO search_text VALUES ('incumbent');
    INSERT INTO hosted_player_latest VALUES ('known',403);`);
  const count = ranked ? 250 : 7;
  const { stage } = fixture(count, ranked);
  const plan = ranked ? prepareServingCatalogue(stage, stage.receipt.stage, new Map(), '2020-01-02')
    : prepareServingCatalogue(stage, stage.receipt.stage);
  let loseReply = false;
  const searchReads = [];
  const db = {
    prepare(sql, budget) {
      if (sql.startsWith("SELECT rowid,title_key")) searchReads.push({ sql, budget });
      return { bind(...values) {
        return { first: () => sqlite.prepare(sql).get(...values) ?? null,
          all: () => ({ results: sqlite.prepare(sql).all(...values) }),
          run: () => sqlite.prepare(sql).run(...values) };
      } };
    },
    async batch(statements) {
      sqlite.exec("BEGIN");
      try {
        for (const statement of statements) statement.run();
        sqlite.exec("COMMIT");
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
      if (loseReply) throw new Error("Lost response after commit");
      return statements.map(() => ({ success: true, meta: { rows_written: 1 } }));
    },
  };
  const grant = async request => ({ ...request, rows: request.writes, deadline: Infinity });
  const rejectHold = async () => assert.fail("A low read budget cannot create a write hold");
  assert.equal((await installServingCatalogueStage(db, plan, rejectHold, Date.now, { allowInstall: false })).outcome,
    "serving-install-awaits-full-read-budget");
  assert.equal((await installServingCatalogueStage(db, plan, grant)).outcome, "installed");
  assert.deepEqual(await runServingCatalogueStaging(db, plan, rejectHold, { remainingReads: () => 0 }),
    { outcome: "checkpointed", completed: 0, total: plan.batches.length, spent: 0 });
  assert.equal((await installServingCatalogueStage(db, plan, async () => null)).outcome, "already-installed");
  assert.equal((await stageServingCatalogueBatch(db, plan, 0, async () => null)).outcome, "quota-deferred");
  await assert.rejects(runServingCatalogueStaging(db, plan, rejectHold, { sealOnly: true }), /requires all checkpoints/);
  loseReply = true;
  assert.equal((await stageServingCatalogueBatch(db, plan, 0, grant)).outcome, "reconciled");
  loseReply = false;
  assert.equal((await stageServingCatalogueBatch(db, plan, 0, grant)).outcome, "already-staged");
  for (let ordinal = 1; ordinal < plan.batches.length; ordinal++) {
    assert.equal((await stageServingCatalogueBatch(db, plan, ordinal, grant)).outcome, "staged");
  }
  assert.equal((await runServingCatalogueStaging(db, plan, rejectHold, { verify: false })).outcome,
    "serving-stage-awaits-full-read-budget");
  if (ranked) {
    sqlite.exec("INSERT INTO next_catalogue_facet SELECT 'zz-extra','',1,game_id FROM next_catalogue_facet LIMIT 1");
    await assert.rejects(verifyServingCatalogueStage(db, plan), /facet count changed/);
    sqlite.exec("DELETE FROM next_catalogue_facet WHERE kind='zz-extra'");
  }
  searchReads.length = 0;
  const { receipt: verified } = await runServingCatalogueStaging(db, plan, rejectHold, { sealOnly: true });
  assert.equal(verified.projectionDigest, plan.d1Receipt.projectionDigest);
  assert.equal(searchReads.length, 1);
  assert.doesNotMatch(searchReads[0].sql, /WHERE/);
  assert.ok(searchReads[0].sql.endsWith("LIMIT " + (plan.counts.game_search + 1)));
  assert.ok(searchReads[0].budget >= plan.counts.game_search + 1);
  assert.equal((await runServingCatalogueStaging(db, plan, rejectHold, { remainingReads: () => 100 })).outcome,
    "serving-stage-awaits-full-read-budget");
  assert.equal(await readServingCatalogueCompletion(db, plan.stage, plan.servingPlanSha256), null);
  await assert.rejects(sealServingCatalogueCompletion(db, plan, { ...verified, projectionDigest: "changed" }, rejectHold),
    /exact verified receipt/);
  assert.equal(await sealServingCatalogueCompletion(db, plan, verified, async () => null), false);
  loseReply = true;
  assert.equal(await sealServingCatalogueCompletion(db, plan, verified, grant), true);
  loseReply = false;
  assert.deepEqual(await readServingCatalogueCompletion(db, plan.stage, plan.servingPlanSha256), verified);
  assert.equal(await sealServingCatalogueCompletion(db, plan, verified, rejectHold), true);
  await assert.rejects(readServingCatalogueCompletion(db, "other stage", plan.servingPlanSha256), /staged scope/);
  sqlite.exec("UPDATE next_catalogue_game SET detail='{}' WHERE slug='sealed-game-0'");
  await assert.rejects(() => verifyServingCatalogueStage(db, plan), /Serving record differs/);
  const originalDetail = plan.batches.flat().find(([table, row]) => table === "game" && row[1] === "sealed-game-0")[1][8];
  sqlite.prepare("UPDATE next_catalogue_game SET detail=? WHERE slug='sealed-game-0'").run(originalDetail);
  assert.equal(sqlite.prepare("SELECT count(*) AS count FROM game").get().count, 1);
  sqlite.exec("BEGIN");
  assert.throws(() => sqlite.exec(servingCatalogueSwap("activate").join(";") + ";INSERT INTO facet VALUES ('bad')"));
  sqlite.exec("ROLLBACK");
  assert.equal(sqlite.prepare("SELECT id FROM game").get().id, "old");
  await db.batch(servingCatalogueSwap("activate").map(sql => db.prepare(sql).bind()));
  assert.equal(sqlite.prepare("SELECT count(*) AS count FROM game").get().count, count);
  assert.equal(sqlite.prepare("SELECT count(*) AS count FROM search_text WHERE search_text MATCH 'sealed'").get().count, count);
  assert.equal(sqlite.prepare("SELECT player_count FROM hosted_player_latest").get().player_count, 403);
  await db.batch(servingCatalogueSwap("rollback").map(sql => db.prepare(sql).bind()));
  assert.equal(sqlite.prepare("SELECT count(*) AS count FROM search_text WHERE search_text MATCH 'incumbent'").get().count, 1);
  assert.equal(sqlite.prepare("SELECT player_count FROM hosted_player_latest").get().player_count, 403);
});

test("replacement keeps compatible checkpoints and removes ineligible identities from both searches", () => {
  const { stage, games, players } = fixture(90);
  const plan = prepareServingCatalogue(stage, stage.receipt.stage);
  const prior = { plan, expectedDigest: plan.servingPlanSha256 };
  const kept = games.slice(1);
  const projection = { schemaVersion: 1, before: "125", games: kept, players, mobile: [] };
  const source = { kind: "frozen-projection", complete: true, controlsSha256: "b".repeat(64),
    projectionSha256: migrationDigest(projection) };
  const d1Receipt = { before: projection.before, projectionDigest: source.projectionSha256,
    visibleIdentitySha256: migrationDigest(kept.map(({ id, slug }) => [id, slug]).sort()) };
  const next = planFullCatalogueStage({ source, projection, d1Receipt });
  const replace = () => prepareServingCatalogue(next, next.receipt.stage, undefined, undefined, prior);
  const updated = replace();
  assert.equal(updated.replaces, plan.servingPlanSha256);
  assert.ok(updated.batchesSha256.some((digest, i) => digest === plan.batchesSha256[i]));
  const byTable = (data, name) => data.batches.flat().filter(([table]) => table === name).map(([, row]) => row);
  const gameRank = byTable(plan, "game").find(row => row[0] === games[0].id)[6];
  const searchRank = byTable(plan, "search_source").find(row => JSON.parse(row[1]).id === games[0].id)[0];
  for (const table of ["game", "game_search", "search_source", "search_text"]) {
    const key = table === "game" ? games[0].id : table === "game_search" ? gameRank : searchRank;
    assert.deepEqual(byTable(updated, table), byTable(plan, table).filter(row => row[0] !== key));
  }
  assert.ok(byTable(updated, "facet").every(row => row[3] !== games[0].id));
  assert.throws(() => prepareServingCatalogue(next, next.receipt.stage, undefined, undefined,
    { plan, expectedDigest: "a".repeat(64) }), /base plan changed/);
  plan.batches[0][0][1][6]++;
  assert.throws(replace, /checkpoint changed/);
});

test("restriction keeps the original source cutoff, preserves evidence and refuses drift", () => {
  const { stage, games, players } = fixture(6);
  const projection = { schemaVersion: 1, before: "124", games, players, mobile: [] };
  const restrict = denied => restrictFrozenStage(stage.receipt, projection, stage.receipt.stage, denied);
  const { stage: next, projection: output, lineage } = restrict([games[1].id]);
  assert.notEqual(next.receipt.stage, stage.receipt.stage);
  assert.equal(next.receipt.sourceControlsSha256, stage.receipt.sourceControlsSha256);
  assert.equal(next.receipt.before, stage.receipt.before);
  assert.deepEqual(output.games, games.filter((_, i) => i !== 1));
  assert.deepEqual(output.players, []);
  assert.deepEqual(lineage.excluded, [games[1].id]);
  assert.deepEqual(restrict([]).projection, projection);
  assert.throws(() => restrict([games[1].id, games[1].id]), /withdrawal inventory/);
  players[0].player_count++;
  assert.throws(() => restrict([]), /pinned frozen/);
});

test("replacement rehearsal reproduces a pinned legacy plan and discards denied rows before charting", () => {
  const { stage, games, players } = fixture(251, true);
  const manifest = { fullCatalogueStage: stage.receipt.stage,
    servingPlanSha256: prepareServingCatalogue(stage, stage.receipt.stage).servingPlanSha256 };
  const derive = () => deriveRestrictedServingPlan(stage.receipt, { schemaVersion: 1, before: "124",
    games, players, mobile: [] }, manifest, [games[1].id], "2020-01-02");
  const { plan, restricted } = derive();
  assert.equal(plan.counts.game, 250);
  assert.equal(plan.replaces, manifest.servingPlanSha256);
  assert.equal(plan.stage, restricted.stage.receipt.stage);
  assert.ok(!JSON.stringify(plan).includes(games[1].id));
  manifest.servingPlanSha256 = "c".repeat(64);
  assert.throws(derive, /cannot be reproduced/);
});

test("search indexes and response evidence apply reviewed graduation only to the verified edition", () => {
  const released = { ...fixture(2).games[0], id: "298478cc-4a3e-4892-9ff6-aeeae15dbfd7",
    slug: "path-of-exile-2", title: "Path of Exile 2", steam_app_id: 2694490, rawg_id: 391403,
    release_date: "2024-12-06", release_status: "early_access" };
  const edition = { ...released, id: fixture(2).games[1].id, slug: "another-edition" };
  const games = [released, edition];
  const projection = { schemaVersion: 1, before: "125", games, players: [], mobile: [] };
  const seal = { kind: "frozen-projection", complete: true, controlsSha256: "b".repeat(64),
    projectionSha256: migrationDigest(projection) };
  const d1Receipt = { before: projection.before, projectionDigest: seal.projectionSha256,
    visibleIdentitySha256: migrationDigest(games.map(({ id, slug }) => [id, slug]).sort()) };
  const stage = planFullCatalogueStage({ source: seal, projection, d1Receipt });
  const rows = prepareServingCatalogue(stage, stage.receipt.stage, new Map()).batches.flat();
  const table = t => rows.filter(([name]) => name === t).map(([, values]) => values);
  const source = table("search_source"), texts = table("search_text");
  const game = table("game").find(row => row[0] === released.id);
  assert.equal(JSON.parse(game[7]).release_date, "2026-12-11");
  assert.equal(JSON.parse(game[8]).release_date, "2026-12-11");
  assert.deepEqual(JSON.parse(game[9]).year, ["2026"]);
  const byId = new Map(source.map(([key, json]) => [JSON.parse(json).id, [key, JSON.parse(json)]]));
  const [key, evidence] = byId.get(released.id);
  assert.equal(evidence.release_date, "2026-12-11");
  assert.equal(evidence.release_status, "released");
  assert.equal(byId.get(edition.id)[1].release_date, "2024-12-06");
  assert.equal(released.release_date, "2024-12-06");
  const sqlite = new DatabaseSync(":memory:");
  try {
    for (const sql of searchSourceSchema) sqlite.exec(sql);
    for (const row of source) sqlite.prepare(searchSourceInsert.source).run(...row);
    for (const row of texts) sqlite.prepare(searchSourceInsert.texts).run(...row);
    const ids = year => sqlite.prepare("SELECT rowid FROM search_text WHERE search_text MATCH ?")
      .all('facets : "|y:' + year + '|"').map(row => row.rowid);
    assert.deepEqual(ids(2026), [key]);
    assert.deepEqual(ids(2024), [byId.get(edition.id)[0]]);
  } finally { sqlite.close(); }
});

test("a recovered source preserves its seal but derives reviewed serving bytes independently of archive replay", () => {
  const { games, players } = fixture(252, true);
  Object.assign(games[0], { id: "298478cc-4a3e-4892-9ff6-aeeae15dbfd7", title: "Path of Exile 2",
    slug: "path-of-exile-2", steam_app_id: 2694490, rawg_id: 391403,
    release_date: "2024-12-06", release_status: "early_access" });
  const projection = { schemaVersion: 1, before: "124", games, players, mobile: [] };
  const source = { kind: "frozen-projection", complete: true, controlsSha256: "b".repeat(64),
    projectionSha256: migrationDigest(projection) };
  const d1Receipt = { before: projection.before, projectionDigest: source.projectionSha256,
    visibleIdentitySha256: migrationDigest(games.map(({ id, slug }) => [id, slug]).sort()) };
  const stage = planFullCatalogueStage({ source, projection, d1Receipt });
  const manifest = { fullCatalogueStage: stage.receipt.stage,
    servingPlanSha256: prepareServingCatalogue(stage, stage.receipt.stage).servingPlanSha256 };
  const derive = reviewed => deriveRestrictedServingPlan(stage.receipt, projection, manifest, [games[1].id],
    "2020-01-02", { reviewed });
  const legacy = derive(false), next = derive(true);
  assert.deepEqual(legacy.restricted.stage.receipt, next.restricted.stage.receipt);
  assert.notEqual(legacy.plan.servingPlanSha256, next.plan.servingPlanSha256);
  const date = ({ plan }) => JSON.parse(plan.batches.flat().find(([t,v]) => t === "game" && v[0] === games[0].id)[1][8]).release_date;
  assert.equal(date(legacy), "2024-12-06");
  assert.equal(date(next), "2026-12-11");
});
