import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { searchSourceSchema, searchSourceInsert } from "../database/search-source-index.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { applyScopedSteamIndexes, scopedSteamIndexesMatch } from "./scoped-steam-indexes.mjs";

const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const denied = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

test("Steam D1 patch moves a retained denial, preserves the mirror, and recovers a lost reply", async () => {
  using sql = new DatabaseSync(":memory:");
  sql.exec(`CREATE TABLE game(id TEXT PRIMARY KEY,rank INTEGER UNIQUE,detail TEXT,card TEXT);
    CREATE TABLE facet(kind TEXT,key TEXT,rank INTEGER,game_id TEXT REFERENCES game(id),PRIMARY KEY(kind,key,rank)) WITHOUT ROWID;
    CREATE VIRTUAL TABLE game_search USING fts5(title_key,developer_key,publisher_key,tokenize='trigram');
    CREATE TABLE hosted_player_latest(id TEXT,count INT);
    INSERT INTO hosted_player_latest VALUES ('${id}',8004)`);
  for (const ddl of searchSourceSchema) sql.exec(ddl);
  const before = JSON.stringify({ id, steam_app_id: 19, title: "Arcade Saga", score: 38 });
  const after = JSON.stringify({ id, steam_app_id: 19, title: "Arcade Saga", score: 80 });
  const other = JSON.stringify({ id: denied, title: "Retained Denial", is_adult: true });
  sql.prepare("INSERT INTO game VALUES (?,?,?,?),(?,?,?,?)").run(id, 2, before, before, denied, 1, other, other);
  sql.prepare("INSERT INTO facet VALUES ('browse','',2,?),('browse','',1,?)").run(id, denied);
  sql.exec("INSERT INTO game_search(rowid,title_key,developer_key,publisher_key) VALUES (2,'arcade saga','','')");
  sql.prepare(searchSourceInsert.source).run(2, before);
  sql.prepare(searchSourceInsert.source).run(1, other);
  sql.prepare(searchSourceInsert.texts).run(2, "arcade saga", "", "", "", "|all|");
  sql.prepare(searchSourceInsert.texts).run(1, "retained denial", "", "", "", "|all|");
  const patch = { ranks: [[id, 2, 1], [denied, 1, 3]], search: [[id, 2, 1], [denied, 1, 3]], facetCount: 2,
    scores: [{ id, appId: 19, oldDetail: before, newDetail: after, oldCard: before, newCard: after,
      oldSearch: before, newSearch: after }],
    legacy: [[2, 1, "arcade saga", "", ""]],
    fts: [[2, 1, "arcade saga", "", "", "", "|all|"], [1, 3, "retained denial", "", "", "", "|all|"]] };
  let batchCalls = 0;
  let drift = true;
  let proofPlan;
  let proofSql;
  const db = {
    prepare(statement) {
      return { bind(...params) {
        return { statement: { sql: statement, params }, first: () => {
          if (statement.startsWith('SELECT exact + matched_facets')) {
            proofSql = statement;
            proofPlan = sql.prepare('EXPLAIN QUERY PLAN ' + statement).all(...params).map(row => row.detail);
          }
          return sql.prepare(statement).get(...params);
        },
          exec() {
            const q = sql.prepare(statement);
            return q.columns().length ? (q.all(...params), { meta: { rows_written: 0 } }) : { meta: { rows_written: q.run(...params).changes } };
          } };
      } };
    },
    batch(statements) {
      batchCalls++;
      if (drift) sql.prepare("UPDATE game SET card='{}' WHERE id=?").run(id);
      sql.exec("BEGIN");
      try {
        for (const item of statements) item.exec();
        sql.exec("COMMIT");
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
      throw Error("Simulated acknowledgement loss");
    },
  };
  const invoke = () => applyScopedSteamIndexes({ db, patch, digest: migrationDigest(patch), ids: [id],
    admit: async () => {}, hold: async request => ({ ...request, rows: request.writes, deadline: Infinity }) });
  await assert.rejects(invoke, /malformed JSON/);
  assert.equal(sql.prepare("SELECT rank FROM game WHERE id=?").get(id).rank, 2);
  sql.prepare("UPDATE game SET card=? WHERE id=?").run(before, id);
  drift = false;
  assert.equal((await invoke()).outcome, "scoped-steam-indexes-persisted");
  assert.ok(await scopedSteamIndexesMatch(db, patch, true));
  assert.equal(proofPlan.filter(line => /^SCAN facet(?: |$)/.test(line)).length, 1, proofPlan.join('\n'));
  assert.equal(proofPlan.filter(line => /^SCAN search_source(?: |$)/.test(line)).length, 1, proofPlan.join('\n'));
  assert.match(proofSql, /sum\(rank=json_extract/);
  assert.doesNotMatch(proofSql, /IN \(SELECT id(?:,rank)? FROM moves/);
  assert.deepEqual({ ...sql.prepare("SELECT rank,detail FROM game WHERE id=?").get(denied) }, { rank: 3, detail: other });
  assert.equal(sql.prepare("SELECT rowid FROM search_text WHERE search_text MATCH 'arcade'").get().rowid, 1);
  assert.equal(sql.prepare("SELECT count FROM hosted_player_latest").get().count, 8004);
  assert.equal((await invoke()).outcome, "scoped-steam-already-applied");
  assert.equal(batchCalls, 2);
});
