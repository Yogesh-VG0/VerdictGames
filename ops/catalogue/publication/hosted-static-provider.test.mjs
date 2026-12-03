import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { acceptStaticCheckpoint, hostedStaticAssetSchema, packStaticCheckpoint,
  prepareHostedStaticProvider, readHostedStaticCheckpoint } from "./hosted-static-provider.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";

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
  const selected = await prepareHostedStaticProvider({
    current: { active: { workerVersion: "old" },
      successor: { workerVersion: "new", assetSha256, expiresAt: 10_000_000, epoch: 0 }, denied: [],
      source: { kind: "frozen-projection" } },
    id: "release", control: { prepare(sql) {
      const prepared = db.prepare(sql);
      return { bind(...params) {
        const execution = prepared.bind(...params);
        return { ...execution, async first() { return (await execution.all()).results[0]; } };
      } };
    } }, catalogue: { prepare(sql) {
      assert.match(sql, /LIMIT 4/);
      return { bind: () => ({ all: async () => ({ results: [] }) }) };
    } }, ledger: { publicationState: async () => ({ epoch: 0, pending: 0, denied: [] }) },
    cloud: { readDeployment: async () => "new" }, verifyActive: async ({ assetSha256: observed }) => {
      assert.equal(observed, assetSha256);
    }, hold: () => assert.fail("Unchanged inventory may not write"), send: () => assert.fail("No new bundle is needed"),
    key, apply: true, clock: () => 0,
  });
  assert.deepEqual(selected, { outcome: "static-provider-checkpoint-verified", assets: 1, change: false });
});
