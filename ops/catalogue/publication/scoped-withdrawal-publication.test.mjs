import { cloudflareRouteIdentity } from "./cloudflare-routing.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { readScopedWithdrawalReceipt, sameScopedWithdrawalWithNewRouting, scopedWithdrawalEnvelope, verifyScopedWithdrawalReceipt } from "./scoped-withdrawal-publication.mjs";

test("scoped withdrawal retains the incumbent data and verifies exact live identities and predecessor", async () => {
  using catalogue = new DatabaseSync(":memory:");
  using control = new DatabaseSync(":memory:");
  const d1 = sqlite => ({ prepare: sql => ({ bind: (...params) => ({
    all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
    first: async () => sqlite.prepare(sql).get(...params) ?? null,
  }) }) });
  catalogue.exec("CREATE TABLE game(id TEXT PRIMARY KEY,slug TEXT UNIQUE); INSERT INTO game VALUES('a','old'),('b','remaining')");
  control.exec("CREATE TABLE hosted_publication_transition(target TEXT,accepted_utc TEXT,receipt TEXT)");
  const active = { generation: "g", projectionSha256: "p", workerVersion: "w" };
  const targets = [{ id: "a", slug: "old" }];
  const denied = ["a"];
  const receipt = await readScopedWithdrawalReceipt(d1(catalogue), active, targets, denied);
  assert.equal(receipt.visibleIdentitySha256, migrationDigest([["b", "remaining"]]));
  const manifest = { sourceDigest: "p", incumbentWithdrawal: receipt, visibleIdentitySha256: receipt.visibleIdentitySha256,
    artifacts: { d1: migrationDigest(receipt) } };
  const candidate = { active, successor: { projectionSha256: "p" }, withdrawal: { targets }, denied, plan: { manifest } };
  await assert.rejects(verifyScopedWithdrawalReceipt(d1(catalogue), d1(control), candidate), /no acknowledged publication/);
  control.prepare("INSERT INTO hosted_publication_transition VALUES ('w','at',?)")
    .run(JSON.stringify({ workerVersion: "w", generation: "g", outcome: "accepted" }));
  assert.deepEqual(await verifyScopedWithdrawalReceipt(d1(catalogue), d1(control), candidate), receipt);
  catalogue.exec("UPDATE game SET slug='other' WHERE id='b'");
  await assert.rejects(verifyScopedWithdrawalReceipt(d1(catalogue), d1(control), candidate), /differs from its signed proof/);
  await assert.rejects(readScopedWithdrawalReceipt(d1(catalogue), active, targets, []), /reviewed scope/);
});

test("protected intake binds the exact six withdrawals and identical fallback assets to their signed body", () => {
  const now = 4000;
  const hex = ch => ch.repeat(64);
  const uuid = n => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
  const active = { workerVersion: uuid(1), generation: hex("a"), assetSha256: hex("b"), sitemapSha256: hex("c"),
    projectionSha256: hex("d"), sourceControlsSha256: hex("e"), epoch: 0, expiresAt: now + 60_000, routingVersion: "dpl_fixture" };
  const manifest = { incumbentWithdrawal: { baseGeneration: active.generation },
    artifacts: { d1: hex("5"), static: hex("9") }, visibleIdentitySha256: hex("6"), epoch: 2, expiresAt: active.expiresAt };
  const expectedGeneration = migrationDigest(manifest);
  const successor = { ...active, workerVersion: uuid(2), generation: expectedGeneration, assetSha256: hex("9"),
    sitemapSha256: hex("1"), workerContentEtag: hex("2"), epoch: 2 };
  const recovery = { ...successor, workerVersion: uuid(3), workerContentEtag: hex("3"), generation: hex("7") };
  const targets = Array.from({ length: 6 }, (_, n) => ({ id: uuid(n + 4), slug: "fixture-" + n }));
  const body = { kind: "generation", active, successor, scopedWithdrawalRecovery: recovery, from: 3000, until: 5000,
    denied: targets.map(row => row.id), canaries: { denied: targets.map(row => "/game/" + row.slug) },
    source: { kind: "frozen-projection", complete: true, controlsSha256: active.sourceControlsSha256 },
    plan: { manifest, manifestSha256: expectedGeneration, generation: expectedGeneration, expectedActive: active.generation },
    withdrawal: { commandId: uuid(10), receiptSha256: hex("4"), targets } };
  const key = Buffer.alloc(32, 5);
  const open = (candidate, when = now, prior, config) => {
    const text = JSON.stringify(candidate);
    return scopedWithdrawalEnvelope(text, createHash("sha256").update(text).digest("hex"), key, when, prior, config);
  };
  assert.deepEqual(open(body).recovery, recovery);
  const retired = { active, kind: "generation", until: 2000, denied: body.denied,
    successor: { workerVersion: uuid(30), generation: hex("1") },
    servingRollback: { release: { workerVersion: uuid(31), generation: hex("2") } },
    plan: { manifest: { fullCatalogueStage: hex("a") } } };
  const prior = { candidate: retired, id: migrationDigest(retired) };
  const extra = [{ id: uuid(11), slug: "newly-ineligible" }];
  const denied = [...body.denied, extra[0].id].sort();
  const tombstonesSha256 = migrationDigest(denied);
  const updated = { ...manifest, tombstonesSha256, incumbentWithdrawal: {
    ...manifest.incumbentWithdrawal, deniedSha256: tombstonesSha256, targetsSha256: migrationDigest(extra) } };
  const generation = migrationDigest(updated);
  const next = { ...body, retireExpiredServing: prior.id, denied,
    successor: { ...successor, generation }, withdrawal: { ...body.withdrawal, targets: extra },
    plan: { ...body.plan, manifest: updated, generation, manifestSha256: generation },
    canaries: { denied: [...body.canaries.denied, "/game/newly-ineligible"] } };
  assert.deepEqual(open(next, now, prior).candidate, next);
  assert.throws(() => open(next), /handoff/);
  assert.throws(() => open({ ...next, retireExpiredServing: undefined }), /reviewed identities/);
  assert.throws(() => open({ ...next, denied: denied.slice(1) }, now, prior), /handoff/);
  for (const patch of [{ until: next.from }, { active: { ...active, assetSha256: hex("7") } },
    { successor }, { servingRollback: { release: recovery } }]) {
    const candidate = { ...retired, ...patch };
    const id = migrationDigest(candidate);
    assert.throws(() => open({ ...next, retireExpiredServing: id }, now, { id, candidate }), /handoff/);
  }
  const workers = Object.fromEntries(["GATEWAY","ORIGIN","SHELL","OWNER","SEARCH","EXPLORE"].map((role,i) =>
    [role, { name: "verdictgames-" + role.toLowerCase(), version: uuid(40+i), etag: hex(String(i)) }]));
  const config = { accountId: "a".repeat(32), cloudflareRouting: {
    zoneId: "b".repeat(32), pin: hex("a"), signedOrigin: active.generation, runtimePin: hex("f"), workers } };
  const to = cloudflareRouteIdentity(config);
  const migrated = { ...updated, withdrawalRoutingHandoff: { from: active.routingVersion, to } };
  const migratedId = migrationDigest(migrated);
  const handoff = { ...next, active: { ...active, routingVersion: to },
    successor: { ...next.successor, routingVersion: to, generation: migratedId },
    scopedWithdrawalRecovery: { ...recovery, routingVersion: to },
    plan: { ...next.plan, manifest: migrated, generation: migratedId, manifestSha256: migratedId } };
  assert.deepEqual(open(handoff, now, prior, config).candidate, handoff);
  assert.throws(() => open(handoff, now, prior), /routing handoff/);
  assert.throws(() => open({ ...handoff, active: { ...handoff.active, workerVersion: uuid(90) } }, now, prior, config), /handoff/);
  for (const drift of [{ signedOrigin: hex("2") }, { runtimePin: hex("5") }, { pin: hex("4") }]) {
    assert.throws(() => open(handoff, now, prior, { ...config, cloudflareRouting: {
      ...config.cloudflareRouting, ...drift } }), /routing handoff/);
  }
  const routingVersion = "dpl_replacement";
  const rebound = { ...body, from: 3900, source: { ...body.source, sealedAt: 3900 },
    active: { ...active, routingVersion }, successor: { ...successor, routingVersion },
    scopedWithdrawalRecovery: { ...recovery, routingVersion } };
  assert.ok(sameScopedWithdrawalWithNewRouting(open(body).candidate, open(rebound).candidate));
  assert.equal(sameScopedWithdrawalWithNewRouting(body, { ...rebound, until: 6000 }), false);
  assert.equal(sameScopedWithdrawalWithNewRouting(body, { ...rebound, denied: [] }), false);
  assert.equal(sameScopedWithdrawalWithNewRouting(body, { ...rebound, withdrawal: { ...body.withdrawal, receiptSha256: hex("0") } }), false);
  assert.equal(sameScopedWithdrawalWithNewRouting(body, { ...rebound, scopedWithdrawalRecovery: { ...recovery, routingVersion, workerVersion: uuid(11) } }), false);
  assert.throws(() => open(body, 5000), /independently staged/);
  assert.throws(() => open({ ...body, scopedWithdrawalRecovery: { ...recovery, assetSha256: active.assetSha256 } }),
    /identical|denial-preserving/);
  assert.throws(() => scopedWithdrawalEnvelope(JSON.stringify(body), hex("0"), key, now), /protected withdrawal intake/);
});
