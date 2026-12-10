import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { acceptStaticCheckpoint, hostedStaticAssetSchema, packStaticCheckpoint,
  prepareHostedStaticProvider, readHostedStaticCheckpoint } from "./hosted-static-provider.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { planProviderStaticGeneration } from "./provider-static-generation.mjs";
import { bindMetadataAssets } from "./provider-metadata-generation.mjs";

const key = Buffer.alloc(32, 17);
const hashes = { "game/world.html": createHash("sha256").update("fixture").digest("hex") };
const manifest = { "/game/world.html": { hash: "a".repeat(32), size: 7 } };
const assetSha256 = migrationDigest(hashes);

function database(t) {
  const store = new DatabaseSync(":memory:");
  t.after(() => store.close());
  store.exec(hostedStaticAssetSchema);
  const db = {
    prepare(sql) {
      return { bind(...params) {
        const stmt = store.prepare(sql);
        return { async all() {
          if (sql.startsWith("SELECT")) return { results: stmt.all(...params), meta: { rows_written: 0 } };
          const { changes } = stmt.run(...params);
          return { results: [], meta: { rows_written: changes } };
        } };
      } };
    },
  };
  return { db, store };
}

test("unsigned upload can only be accepted with the exact reviewed transfer digest", async t => {
  const { db, store } = database(t);
  const rows = packStaticCheckpoint({ hashes, manifest }, assetSha256);
  for (const row of rows) store.prepare("INSERT INTO hosted_static_asset_checkpoint VALUES (?,?,?,?,?)").run(...row);
  const hold = async ({ batchSha256, writes }) => ({ batchSha256, rows: writes, deadline: Infinity });
  await assert.rejects(readHostedStaticCheckpoint(db, assetSha256, key), /signature changed/);
  await assert.rejects(acceptStaticCheckpoint(db, assetSha256, key, "9".repeat(64), hold), /signature changed/);
  assert.deepEqual(await acceptStaticCheckpoint(db, assetSha256, key, rows[0][3], hold), {
    outcome: "static-provider-checkpoint-accepted", assets: 1,
  });
  assert.deepEqual(await readHostedStaticCheckpoint(db, assetSha256, key), { hashes, manifest });
  await assert.rejects(readHostedStaticCheckpoint(db, assetSha256, Buffer.alloc(32, 18)), /signature changed/);
});

test("a published SHA-256 inventory cannot authenticate a modified provider upload manifest", async t => {
  const { db, store } = database(t);
  const rows = packStaticCheckpoint({ hashes, manifest }, assetSha256, key);
  const other = packStaticCheckpoint({ hashes, manifest: { "/game/world.html": { hash: "b".repeat(32), size: 7 } } }, assetSha256);
  store.prepare("INSERT INTO hosted_static_asset_checkpoint VALUES (?,?,?,?,?)").run(...rows[0].slice(0, 4), other[0][4]);
  await assert.rejects(readHostedStaticCheckpoint(db, assetSha256, key), /signature changed/);
});

test("an accepted package without a qualified change is read back without writes or uploads", async t => {
  const { db, store } = database(t);
  for (const row of packStaticCheckpoint({ hashes, manifest }, assetSha256, key)) {
    store.prepare("INSERT INTO hosted_static_asset_checkpoint VALUES (?,?,?,?,?)").run(...row);
  }
  store.exec(`CREATE TABLE hosted_publication_transition (predecessor TEXT, target TEXT, candidate_sha256 TEXT,
    accepted_utc TEXT); INSERT INTO hosted_publication_transition VALUES ('old','new','release','2026-12-03')`);
  const input = {
    current: { active: { workerVersion: "old" },
      successor: { workerVersion: "new", assetSha256, expiresAt: 20_000_000, epoch: 0 }, denied: [],
      source: { kind: "frozen-projection" } },
    id: "release", control: { prepare(sql) {
      const prepared = db.prepare(sql);
      return { bind(...params) {
        const execution = prepared.bind(...params);
        return { ...execution, async first() { return (await execution.all()).results[0]; } };
      } };
    } }, catalogue: { prepare(sql) {
      assert.match(sql, /LIMIT 8/);
      return { bind: () => ({ all: async () => ({ results: [] }) }) };
    } }, ledger: { publicationState: async () => ({ epoch: 0, pending: 0, denied: [] }) },
    cloud: { readDeployment: async () => "new", readLatestVersion: async () => "new" }, verifyActive: async ({ assetSha256: observed }) => {
      assert.equal(observed, assetSha256);
    }, hold: () => assert.fail("Unchanged inventory may not write"), send: () => assert.fail("No new bundle is needed"),
    key, apply: true, clock: () => 0,
  };
  const selected = await prepareHostedStaticProvider(input);
  assert.deepEqual(selected, { outcome: "static-provider-checkpoint-verified", assets: 1, change: false });
  assert.equal(await prepareHostedStaticProvider({
    ...input, recoverOnly: true,
    catalogue: { prepare: () => assert.fail("A recovery-only slot must not fetch new candidates") },
  }), null);
});

for (const metadata of [false, true]) test(metadata
  ? "requalifies an expired inactive metadata draft against new application aliases"
  : "recovers a durable draft after an upload without replaying the provider mutation", async t => {
  const { db, store } = database(t);
  const digest = value => createHash("sha256").update(value).digest("hex");
  const now = 16_000_000;
  const generation = digest("active");
  const predecessor = "067db655-c556-4289-9494-5412455a6e00";
  const latest = "54072222-9911-4bcb-a0be-dc1376311535";
  const assetHashes = { ...hashes, "sitemap-catalogue.xml": digest("sitemap") };
  const providerManifest = { ...manifest, "/sitemap-catalogue.xml": { hash: "a".repeat(32), size: 7 } };
  const accepted = { generation, workerVersion: predecessor, assetSha256: migrationDigest(assetHashes),
    projectionSha256: digest("source"), sourceControlsSha256: digest("controls"), sitemapSha256: assetHashes["sitemap-catalogue.xml"],
    epoch: 0, routingVersion: "dpl_fixture12345", expiresAt: 33_000_000 };
  const provider = { gameId: "6468e278-a0e4-4bab-9126-de227a8d2b62", slug: "world", providerId: 401, before: 82, after: 81,
    observedAt: now - 100, slot: Math.floor((now - 100) / 3_600_000), evidenceSha256: digest("receipt") };
  const fence = { epoch: 0, pending: 0, denied: [] };
  const modified = { ...assetHashes, "game/world.html": digest("updated") };
  const detail = { id: provider.gameId, slug: provider.slug, rawg_id: 401, title: "World", screenshots: [] };
  const fields = { rawg_description: "A complete standalone adventure through a hand-painted mountain and several villages." };
  const refresh = metadata ? { kind: "rawg-metadata", baseGeneration: generation, id: detail.id, slug: detail.slug,
    observedAt: now - 100, providerId: 401, sourceSha256: migrationDigest(detail), evidenceSha256: migrationDigest(fields),
    patch: { description: fields.rawg_description } } : provider;
  if (metadata) accepted.expiresAt += 16_000_000;
  const plan = metadata ? bindMetadataAssets({ active: accepted, baseline: assetHashes, hashes: modified, refresh, state: fence }).plan
    : planProviderStaticGeneration({ active: accepted, refresh, baseline: assetHashes,
      hashes: modified, state: fence, expiresAt: accepted.expiresAt, now });
  const bundle = "export default " + JSON.stringify(plan.generation);
  const draft = { generation: plan.generation, predecessor, oldAssets: accepted.assetSha256, routingVersion: accepted.routingVersion,
    refresh, from: now, until: now + 3 * 3_600_000, bundleSha256: digest(bundle) };
  const insert = store.prepare("INSERT INTO hosted_static_asset_checkpoint VALUES (?,?,?,?,?)");
  for (const row of packStaticCheckpoint({ hashes: assetHashes, manifest: providerManifest }, accepted.assetSha256, key)) insert.run(...row);
  for (const row of packStaticCheckpoint({ hashes: modified, manifest: providerManifest, draft },
    plan.manifest.artifacts.static, key)) insert.run(...row);
  store.exec(`CREATE TABLE hosted_publication_transition (predecessor TEXT,target TEXT,candidate_sha256 TEXT,accepted_utc TEXT);
    INSERT INTO hosted_publication_transition VALUES ('prior','${predecessor}','accepted','2026-12-03')`);
  const control = { prepare(sql) {
    return { bind(...params) {
      const run = db.prepare(sql).bind(...params);
      return { ...run, async first() { return (await run.all()).results[0]; } };
    } };
  } };
  const opts = { current: { active: { workerVersion: "prior" }, successor: accepted, denied: [],
    canaries: { visible: ["/game/world", "/developers/world"], denied: [] },
    source: { kind: "frozen-projection", complete: true, sealedAt: now - 1 } }, id: "accepted", control,
    catalogue: { prepare: () => ({ bind: () => ({ first: async () => metadata
      ? { detail: JSON.stringify(detail), observed_at: refresh.observedAt, fields: JSON.stringify(fields) }
      : ({ slug: provider.slug, mapped_id: provider.providerId,
      provider_id: provider.providerId, rating: 82, critic: 82, rawg: null, score_source: "steam", observed_at: provider.observedAt,
      certificate: generation, evidence_sha256: provider.evidenceSha256, fields: JSON.stringify({ igdb_rating: 81 }) }) }) }) },
    ledger: { publicationState: async () => fence }, hold: () => assert.fail("Recovery must not reserve another upload"),
    cloud: { readDeployment: async () => predecessor, readLatestVersion: async () => latest, readVersion: async () => ({
      resources: { script: { etag: digest("provider etag") }, bindings: [
        { name: "PUBLIC_CATALOGUE_GENERATION", type: "plain_text", text: plan.generation },
        { name: "PUBLICATION_ASSET_SHA256", type: "plain_text", text: plan.manifest.artifacts.static },
      ] },
    }) }, config: { accountId: "fixture", workerName: "fixture" }, readToken: "fixture", key,
    routingVersion: metadata ? "dpl_newAliases123" : accepted.routingVersion,
    source: metadata ? { begin: async (_, read) => read(Object.assign(async () => [detail], {
      unsafe: () => ({ simple: async () => {} }),
    })) } : undefined,
    verifyActive: async proof => assert.equal(proof.routingVersion, opts.routingVersion),
    apply: true, recoverOnly: true, clock: () => metadata ? draft.until + 100 : now + 100,
  };
  const reply = code => async (url, request) => {
    assert.ok(url.endsWith("/" + latest + "?include=modules") && request.redirect === "manual" && !request.method);
    return Response.json({ success: true, result: { id: latest, main_module: "scoped-expiry-worker.js",
      modules: [{ name: "scoped-expiry-worker.js", content_type: "application/javascript+module",
        content_base64: Buffer.from(code).toString("base64") }] } });
  };
  const result = await prepareHostedStaticProvider({ ...opts, send: reply(bundle) });
  assert.equal(result.recovered, true);
  assert.equal(result.transferred, 0);
  assert.equal(result.candidate.successor.workerVersion, latest);
  assert.equal(result.candidate.successor.generation, plan.generation);
  if (metadata) {
    assert.equal(result.candidate.stagedRoutingVersion, accepted.routingVersion);
    assert.equal(result.candidate.successor.routingVersion, opts.routingVersion);
    assert.equal(result.candidate.until - result.candidate.from, 30 * 60_000);
    const changed = { ...detail, rawg_id: 402 };
    const source = { begin: async (_, read) => read(Object.assign(async () => [changed], {
      unsafe: () => ({ simple: async () => {} }),
    })) };
    await assert.rejects(prepareHostedStaticProvider({ ...opts, source, send: reply(bundle) }),
      /authoritative metadata changed/);
  }
  await assert.rejects(prepareHostedStaticProvider({ ...opts, send: reply("wrong Worker") }), /differs from (?:its|the) signed draft/);
});
