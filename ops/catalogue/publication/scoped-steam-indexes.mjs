import assert from "node:assert/strict";
import { brotliDecompressSync } from "node:zlib";
import { migrationDigest } from "./reconcile-current-data.mjs";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const scoreFields = new Set(["steam_positive_count", "steam_total_count", "review_count", "user_score", "score_source",
  "confidence", "community_score", "critic_score", "critic_source_count", "score", "verdict_score", "verdict_label"]);
const isKey = n => Number.isSafeInteger(n) && n > 0;
const json = JSON.stringify;
const scopedProofReadLimit = 250_000;

function assertMoves(moves) {
  assert.ok(Array.isArray(moves) && moves.length <= 256);
  for (const [id, before, after] of moves) {
    assert.ok(uuid.test(id) && isKey(before) && isKey(after) && before !== after, "Invalid scoped index move");
  }
  for (const index of [0, 1, 2]) assert.equal(new Set(moves.map(move => move[index])).size, moves.length);
}

// Signed manifests bind these exact physical keys and FTS inputs. This code
// leaves the player mirror and observation history tables outside the batch.
export function validateScopedSteamIndexes(patch, digest, ids) {
  assert.equal(migrationDigest(patch), digest, "The signed Steam index patch changed");
  const { ranks, search, scores, legacy, fts, facetCount } = patch;
  assertMoves(ranks);
  assertMoves(search);
  assert.ok(isKey(facetCount) && facetCount <= 4000 && legacy.length <= ranks.length && fts.length === search.length);
  assert.ok(ids.length >= 1 && ids.length <= 5 && new Set(ids).size === ids.length);
  assert.deepEqual(scores.map(row => row.id).sort(), ids);
  for (const { id, appId, oldDetail, newDetail, oldCard, newCard, oldSearch, newSearch } of scores) {
    assert.ok(uuid.test(id) && isKey(appId));
    for (const [before, after] of [[oldDetail, newDetail], [oldCard, newCard], [oldSearch, newSearch]]) {
      const a = JSON.parse(before);
      const b = JSON.parse(after);
      assert.equal(a.id, id);
      assert.equal(b.id, id);
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        if (!scoreFields.has(key)) assert.deepEqual(b[key], a[key], "The scoped Steam score patch changes a non-score field");
      }
    }
    assert.equal(JSON.parse(oldDetail).steam_app_id, appId);
    assert.equal(JSON.parse(newDetail).steam_app_id, appId);
  }
  const matching = (entries, moves, width) => {
    const byOld = new Map(moves.map(([, from, to]) => [from, to]));
    assert.equal(new Set(entries.map(row => row[0])).size, entries.length);
    assert.ok(entries.every(([from, to, ...columns]) => byOld.get(from) === to && columns.length === width &&
      columns.every(value => typeof value === "string")), "FTS rows differ from the exact scoped moves");
  };
  matching(legacy, ranks, 3);
  matching(fts, search, 5);
  assert.ok(Buffer.byteLength(json(patch)) <= 300_000, "Scoped Steam patch is too large for one D1 transaction");
}

export function verifyScopedSteamPlanProjection(patch, planRows) {
  const byId = new Map(planRows.map(row => [row.game_id, row]));
  assert.equal(byId.size, patch.scores.length, "Different reviewed Steam plan scope");
  for (const score of patch.scores) {
    const row = byId.get(score.id);
    const detail = JSON.parse(score.newDetail);
    assert.ok(row?.source?.steam_app_id === score.appId && row.source.slug === detail.slug &&
      row.observation?.status === "prepared", "The index patch differs from the reviewed source identity");
    const { proposed } = row.observation;
    assert.ok(Object.keys(proposed).every(key => scoreFields.has(key)));
    for (const [before, after] of [[score.oldDetail, score.newDetail], [score.oldCard, score.newCard], [score.oldSearch, score.newSearch]]) {
      const original = JSON.parse(before);
      const expected = Object.fromEntries(Object.entries(original).map(([name, value]) =>
        [name,Object.hasOwn(proposed,name) ? proposed[name] : value]));
      assert.deepEqual(JSON.parse(after), expected, "An index score differs from the reviewed provider evidence");
    }
    for (const key of ["steam_total_count", "review_count", "score", "verdict_score"]) {
      assert.equal(detail[key], proposed[key], "Required corrected score evidence is missing");
    }
  }
}

function checks(db, patch, forward) {
  const i = forward ? 2 : 1;
  const before = forward ? "new" : "old";
  const scores = patch.scores.map(row => [row.id, row[before + "Detail"], row[before + "Card"], row[before + "Search"]]);
  // Avoid an indexed temporary-table lookup for each facet. Workerd meters
  // repeated membership reads even when SQLite shows one outer table scan.
  const ranksByGame = json(Object.fromEntries(patch.ranks.map(move => [move[0], move[i]])));
  const searchByGame = json(Object.fromEntries(scores.map(([id,,, evidence]) => [id, evidence])));
  const facetRank = `json_extract(?,'$."' || game_id || '"')`;
  const sourceEvidence = `json_extract(?,'$."' || (evidence->>'id') || '"')`;
  return db.prepare(`SELECT exact + matched_facets AS exact,
      total_facets - matched_facets + truncated AS unexpected_facets, reserved_keys
    FROM (
      WITH moves AS MATERIALIZED (SELECT value->>0 AS id, value->>CAST(? AS INTEGER) AS rank FROM json_each(?)),
        score AS MATERIALIZED (SELECT value FROM json_each(?)),
        facets AS MATERIALIZED (
          SELECT count(*) >= 100001 AS truncated,
            coalesce(sum(${facetRank} IS NOT NULL),0) AS total_facets,
            coalesce(sum(rank=${facetRank}),0) AS matched_facets
          FROM (SELECT game_id,rank FROM facet LIMIT 100001)
        ),
        search_inventory AS MATERIALIZED (
          SELECT count(*) >= 12001 AS truncated,
            coalesce(sum(evidence=${sourceEvidence}),0) AS matched_scores
          FROM (SELECT evidence FROM search_source LIMIT 12001)
        )
      SELECT
        (SELECT count(*) FROM moves m CROSS JOIN game g ON g.id=m.id AND g.rank=m.rank) +
        (SELECT count(*) FROM json_each(?) m CROSS JOIN search_source s
          ON s.ordinal=m.value->>CAST(? AS INTEGER) AND s.evidence->>'id'=m.value->>0) +
        (SELECT count(*) FROM json_each(?) m CROSS JOIN game_search g
          ON g.rowid=m.value->>CAST(? AS INTEGER) AND g.title_key=m.value->>2 AND g.developer_key=m.value->>3 AND g.publisher_key=m.value->>4) +
        (SELECT count(*) FROM json_each(?) m CROSS JOIN search_text t ON t.rowid=m.value->>CAST(? AS INTEGER)
          WHERE search_text MATCH 'shorts : "|all|"') +
        (SELECT count(*) FROM score m CROSS JOIN game g ON g.id=m.value->>0 AND g.detail=m.value->>1 AND g.card=m.value->>2) +
        search_inventory.matched_scores AS exact,
        facets.truncated + search_inventory.truncated AS truncated,
        (SELECT count(*) FROM moves m CROSS JOIN game g ON g.rank=-m.rank) +
        (SELECT count(*) FROM json_each(?) m CROSS JOIN search_source s ON s.ordinal=-(m.value->>CAST(? AS INTEGER))) AS reserved_keys,
        facets.total_facets, facets.matched_facets
      FROM facets CROSS JOIN search_inventory
    )`, scopedProofReadLimit)
    .bind(i, json(patch.ranks), json(scores), ranksByGame, ranksByGame, searchByGame, json(patch.search), i,
      json(patch.legacy), i - 1, json(patch.fts), i - 1, json(patch.search), i);
}

function expected(patch) {
  return patch.ranks.length + patch.search.length + patch.facetCount + patch.legacy.length + patch.fts.length + 2 * patch.scores.length;
}

export async function scopedSteamIndexesMatch(db, patch, forward) {
  const proof = await checks(db, patch, forward).first();
  return proof?.exact === expected(patch) && proof.unexpected_facets === 0 && proof.reserved_keys === 0;
}

export function scopedSteamIndexWriteCount(patch) {
  return 12 * patch.ranks.length + 2 * patch.facetCount + 4 * (patch.legacy.length + patch.fts.length) +
    4 * patch.search.length + 4 * patch.scores.length;
}

export async function applyScopedSteamIndexes({ db, patch, digest, ids, hold, admit, clock = Date.now }) {
  validateScopedSteamIndexes(patch, digest, ids);
  await admit();
  if (!await scopedSteamIndexesMatch(db, patch, false)) {
    assert.ok(await scopedSteamIndexesMatch(db, patch, true), "Scoped Steam predecessor differs from the reviewed evidence");
    return { outcome: "scoped-steam-already-applied" };
  }
  const writes = scopedSteamIndexWriteCount(patch);
  const batchSha256 = migrationDigest({ purpose: "scoped-steam-indexes", digest });
  const permit = await hold({ batchSha256, writes });
  assert.ok(permit?.batchSha256 === batchSha256 && permit.rows === writes && clock() < permit.deadline);
  await admit();
  const check = checks(db, patch, false).statement;
  const checked = db.prepare(`SELECT json_extract(CASE WHEN exact=? AND unexpected_facets=0 AND reserved_keys=0
    THEN '[1]' ELSE 'scope changed' END,'$[0]') FROM (${check.sql})`, scopedProofReadLimit)
    .bind(expected(patch), ...check.params);
  const rank = json(patch.ranks);
  const search = json(patch.search);
  const scores = json(patch.scores);
  const ranksByGame = json(Object.fromEntries(patch.ranks.map(([id,, after]) => [id, after])));
  const searchByGame = json(Object.fromEntries(patch.scores.map(({ id, newSearch }) => [id, newSearch])));
  const facetRank = `json_extract(?,'$."' || game_id || '"')`;
  const searchEvidence = `json_extract(?,'$."' || (evidence->>'id') || '"')`;
  const legacy = json(patch.legacy);
  const fts = json(patch.fts);
  const bind = (statement, params, maxRead = 4_096) => db.prepare(statement, maxRead).bind(...params);
  const ops = [
    bind("UPDATE game SET rank=-rank WHERE id IN (SELECT value->>0 FROM json_each(?))", [rank]),
    bind(`UPDATE facet SET rank=-rank WHERE ${facetRank} IS NOT NULL`, [ranksByGame], 100_000),
    bind("UPDATE search_source SET ordinal=-ordinal WHERE ordinal IN (SELECT value->>1 FROM json_each(?))", [search]),
    bind("DELETE FROM game_search WHERE rowid IN (SELECT value->>0 FROM json_each(?))", [legacy]),
    bind(`INSERT INTO search_text(search_text,rowid,title,developer,publisher,facets,shorts)
      SELECT 'delete',value->>0,value->>2,value->>3,value->>4,value->>5,value->>6 FROM json_each(?)`, [fts]),
    bind("UPDATE game AS g SET rank=m.value->>2 FROM json_each(?) m WHERE g.id=m.value->>0", [rank]),
    bind(`UPDATE facet SET rank=${facetRank} WHERE ${facetRank} IS NOT NULL`, [ranksByGame, ranksByGame], 100_000),
    bind("UPDATE search_source AS s SET ordinal=m.value->>2 FROM json_each(?) m WHERE s.ordinal=-(m.value->>1)", [search]),
    bind(`INSERT INTO game_search(rowid,title_key,developer_key,publisher_key)
      SELECT value->>1,value->>2,value->>3,value->>4 FROM json_each(?)`, [legacy]),
    bind(`INSERT INTO search_text(rowid,title,developer,publisher,facets,shorts)
      SELECT value->>1,value->>2,value->>3,value->>4,value->>5,value->>6 FROM json_each(?)`, [fts]),
    bind(`UPDATE game AS g SET detail=m.value->>'newDetail',card=m.value->>'newCard'
      FROM json_each(?) m WHERE g.id=m.value->>'id'`, [scores]),
    bind(`UPDATE search_source SET evidence=${searchEvidence} WHERE ${searchEvidence} IS NOT NULL`,
      [searchByGame, searchByGame], 60_000),
  ];
  let written;
  try {
    const result = await db.batch([checked, ...ops]);
    assert.equal(result.length, ops.length + 1);
    written = result.reduce((sum, row) => sum + row.meta.rows_written, 0);
  } catch (error) {
    if (!await scopedSteamIndexesMatch(db, patch, true)) throw error;
  }
  assert.ok((written === undefined || Number.isSafeInteger(written) && written <= writes) &&
    await scopedSteamIndexesMatch(db, patch, true), "Scoped Steam write could not be verified");
  await admit();
  return { outcome: "scoped-steam-indexes-persisted", digest, rowsWritten: written };
}

export function readScopedSteamIndexProof(candidate) {
  const manifest = candidate.plan?.manifest;
  const correction = manifest?.steamScoreCorrection;
  if (correction?.indexesSha256 === undefined) return null;
  const { indexesSha256, gameIds, planSha256, predecessorProjectionSha256 } = correction;
  const encoded = candidate.scopedSteamIndexPatch;
  assert.ok(typeof encoded === 'string' && encoded.length <= 24_000 && /^[A-Za-z0-9+/]+={0,2}$/.test(encoded),
    'Invalid protected Steam index attachment');
  const patch = JSON.parse(brotliDecompressSync(Buffer.from(encoded, 'base64'), { maxOutputLength: 300_000 }));
  validateScopedSteamIndexes(patch, indexesSha256, gameIds);
  assert.ok(/^[a-f0-9]{64}$/.test(predecessorProjectionSha256) &&
    (correction.purpose === 'recovery' || predecessorProjectionSha256 === candidate.active.projectionSha256));
  const receipt = { kind: 'incumbent-scoped-steam-indexes-v1', predecessorProjectionSha256, indexesSha256, planSha256,
    visibleIdentitySha256: manifest.visibleIdentitySha256 };
  const projection = migrationDigest(receipt);
  assert.ok(projection === manifest.sourceDigest && projection === candidate.successor.projectionSha256 &&
    projection === manifest.artifacts.d1, 'The signed release differs from the scoped Steam receipt');
  assert.ok(patch.scores.every(({ id }) => !candidate.denied.includes(id)), 'A scoped Steam target is withdrawn');
  return { patch, digest: indexesSha256, ids: gameIds };
}
