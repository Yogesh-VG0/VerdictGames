import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { readScopedWithdrawalReceipt, verifyScopedWithdrawalReceipt } from "./scoped-withdrawal-publication.mjs";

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
