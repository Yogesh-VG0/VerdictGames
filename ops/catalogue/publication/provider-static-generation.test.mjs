import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { applyProviderStaticRating, planProviderStaticGeneration, providerStaticCandidate, updateStaticIgdbRating,
  verifyProviderStaticReceipt } from "./provider-static-generation.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";

const now = 6_440_000;
const refresh = { gameId: "c9e57920-985f-4bbf-8cc2-f3277ef79c43", slug: "lego-party", providerId: 347661,
  before: 82, after: 81, observedAt: 4_000_000, slot: 1, evidenceSha256: "5".repeat(64) };
const game = "game/lego-party.html";
const baseline = { [game]: "1".repeat(64), "sitemap-catalogue.xml": "2".repeat(64) };
const active = { workerVersion: "78412a66-44fa-44b1-8946-1292a8aa611a", generation: "3".repeat(64), epoch: 0,
  expiresAt: now + 90_000, assetSha256: migrationDigest(baseline), sitemapSha256: baseline["sitemap-catalogue.xml"],
  routingVersion: "dpl_test-production", projectionSha256: "6".repeat(64), sourceControlsSha256: "7".repeat(64) };
const state = { epoch: 0, pending: 0, denied: [] };
const hashes = { ...baseline, [game]: "4".repeat(64) };
const source = { kind: "frozen-projection", complete: true, sealedAt: now - 300 };

function candidate() {
  const plan = planProviderStaticGeneration({ active, refresh, baseline, hashes, state, expiresAt: active.expiresAt, now });
  return providerStaticCandidate({ plan, from: now - 200, until: now + 2000,
    staged: { workerVersion: "3225b625-2d93-4ad5-b00e-a4a02cb46655", workerContentEtag: "8".repeat(64) } },
  { active, denied: state.denied, source, canaries: { visible: ["/developers/smg-studio"], denied: ["/game/withdrawn"] } }, now);
}

test("admits a one-document overlay and keeps the accepted source and sitemap", () => {
  const release = candidate();
  assert.equal(release.successor.projectionSha256, active.projectionSha256);
  assert.equal(release.successor.sitemapSha256, active.sitemapSha256);
  assert.equal(release.canaries.changedDocuments["/game/lego-party"], hashes[game]);
  assert.throws(() => planProviderStaticGeneration({ active, refresh, baseline, state, now, expiresAt: active.expiresAt,
    hashes: { ...hashes, "sitemap-catalogue.xml": "a".repeat(64) } }), /selected game document/);
});

test("updates precisely the qualified provider and IGDB-only critic values once", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE game(id TEXT PRIMARY KEY, slug TEXT, detail TEXT);
    CREATE TABLE catalogue_provider_evidence(game_id TEXT, provider TEXT, provider_id INTEGER, observed_at INTEGER, fields TEXT);
    CREATE TABLE catalogue_provider_slot(slot INTEGER PRIMARY KEY, certificate TEXT, evidence_sha256 TEXT);`);
  const details = { igdb_id: refresh.providerId, igdb_rating: 82, critic_score: 82, score_source: "steam", score: 84,
    user_score: 87, review_count: 1304, verdict_score: 84 };
  db.prepare("INSERT INTO game VALUES(?,?,?)").run(refresh.gameId, refresh.slug, JSON.stringify(details));
  db.prepare("INSERT INTO catalogue_provider_evidence VALUES(?,?,?,?,?)").run(refresh.gameId, "igdb", refresh.providerId, refresh.observedAt,
    JSON.stringify({ igdb_rating: refresh.after }));
  db.prepare("INSERT INTO catalogue_provider_slot VALUES(?,?,?)").run(refresh.slot, active.generation, refresh.evidenceSha256);
  const bound = { prepare(text) { return { bind(...params) {
    return { first: async () => db.prepare(text).get(...params) ?? null, all: async () => ({
      results: db.prepare(text).all(...params), meta: { rows_written: 1 },
    }) };
  } }; } };
  let holds = 0;
  const hold = async input => { holds++; return { ...input, rows: input.writes, deadline: now + 300 }; };
  const release = candidate();
  await applyProviderStaticRating(bound, release, hold, () => now);
  await applyProviderStaticRating(bound, release, hold, () => now);
  assert.equal(holds, 1);
  assert.deepEqual(JSON.parse(db.prepare("SELECT detail FROM game").get().detail), { ...details, igdb_rating: 81, critic_score: 81,
    published_igdb: { id: refresh.providerId, rating: 81, observedAt: refresh.observedAt } });
  db.prepare("UPDATE catalogue_provider_slot SET certificate=?").run("9".repeat(64));
  await assert.rejects(verifyProviderStaticReceipt(bound, release, now), /predecessor rating changed/);
});

test("removes exactly the old rating from presentational and hydration fields", () => {
  const html = String.raw`<link rel="canonical" href="https://www.verdict.games/game/lego-party">
    ${refresh.gameId}<p class="text-xl font-bold text-score-good">82</p><p class="text-[10px] text-tertiary uppercase tracking-wider">IGDB critics</p>
    <p>82</p><div title="IGDB critics: 82"><span>IGDB critics</span><span>82</span></div>
    <div><span>Critic Score</span><span class="font-bold tabular-nums text-score-great">82</span></div><div class="h-1.5 bg-surface-2 rounded-full overflow-hidden"><div class="h-full rounded-full stat-bar-fill bg-score-great" style="--fill-width:82%"></div></div>
    \"igdbRating\":82,\"criticScore\":82,\"userScore\":87,`;
  const updated = updateStaticIgdbRating(html, refresh);
  assert.equal(updated.split("82").length - 1, 1);
  assert.ok(updated.includes(String.raw`\"igdbRating\":81,\"criticScore\":81,\"userScore\":87,`));
  const crossedBand = updateStaticIgdbRating(html, { ...refresh, after: 40 });
  assert.match(crossedBand, /text-xl font-bold text-score-bad">40<\/p>/);
  assert.match(crossedBand, /stat-bar-fill bg-score-bad" style="--fill-width:40%"/);
  const unrelated = html + '<div style="--fill-width:82%"></div>';
  assert.match(updateStaticIgdbRating(unrelated, refresh), /style="--fill-width:82%"><\/div>$/);
  assert.throws(() => updateStaticIgdbRating(html + html, refresh), /exact critic field/);
});
