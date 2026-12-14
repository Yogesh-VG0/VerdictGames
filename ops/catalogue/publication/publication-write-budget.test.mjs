import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createPublicationWriteBudget, servingWriteHeadroom, publicationWriteBudgetSchema } from "./publication-write-budget.mjs";

const request = (digit, writes) => ({ batchSha256: digit.repeat(64), writes });
const start = "2026-12-02T10:00:00.000Z";
const fresh = { observedAt: start, utcDay: "2026-12-02", rowsWritten: 19_887, plan: "free", scope: "account" };

function fixture(t, overrides, current = start) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(publicationWriteBudgetSchema);
  const binding = { prepare: sql => ({ bind: (...params) => ({ first: async () => db.prepare(sql).get(...params) }) }) };
  const budget = createPublicationWriteBudget(binding, async () => ({ ...fresh, ...overrides }),
    { clock: () => Date.parse(current) });
  return { budget, db, binding };
}

test("simultaneous holds stay below the account cap and preserve recovery capacity", async t => {
  const { budget, db } = fixture(t, { rowsWritten: 94_887 });
  const [first, second] = await Promise.all([budget(request("a", 80)), budget(request("b", 80))]);
  assert.equal([first, second].filter(Boolean).length, 1);
  const winner = first ?? second;
  assert.equal(await budget({ ...winner, writes: winner.rows }), null);
  assert.equal(await budget(request("c", 32)), null);
  assert.ok(await budget(request("d", 31)));
  assert.equal(await budget(request("e", 1)), null);
  assert.equal(db.prepare("SELECT SUM(held_rows) AS held FROM publication_write_hold").get().held, 113);
});

test("the former Search and Browse reservation does not block measured batches", async t => {
  const { budget } = fixture(t);
  assert.ok(await budget(request("a", 50_000)));
  assert.ok(await budget(request("b", 25_111)));
  assert.equal(await budget(request("c", 1)), null);
});

test("daily hold accounting refuses a truncated indexed bucket", async t => {
  const { budget, db } = fixture(t, { rowsWritten: 0 });
  const insert = db.prepare("INSERT INTO publication_write_hold VALUES (?,?,?)");
  for (let i = 0; i < 4097; i++) insert.run(fresh.utcDay, i.toString(16).padStart(64, "0"), 2);
  assert.equal(await budget(request("e", 1)), null);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM publication_write_hold").get().n, 4097);
});

test("stale, missing, partial and previous-day quota evidence cannot admit writes", async t => {
  const cases = [
    [{ observedAt: null }, start],
    [{ observedAt: "2026-12-02T09:58:00.000Z" }, start],
    [{ rowsWritten: null }, start],
    [{ scope: "database" }, start],
    [{ plan: "paid" }, start],
    [{ observedAt: "2026-12-01T23:59:59.999Z" }, "2026-12-02T00:00:00.000Z"],
    [{ observedAt: "2026-12-02T23:58:00.000Z" }, "2026-12-02T23:58:30.000Z"],
  ];
  for (const [sample, now] of cases) {
    const { budget, db } = fixture(t, sample, now);
    assert.equal(await budget(request("f", 30)), null);
    assert.equal(db.prepare("SELECT COUNT(*) AS holds FROM publication_write_hold").get().holds, 0);
  }
});


test("verified staging settlement charges measured writes plus both ledger writes and leaves uncertain holds intact", async t => {
  const { db } = fixture(t);
  const binding = { prepare: sql => ({ bind: (...params) => ({ first: async () => db.prepare(sql).get(...params) ?? null }) }) };
  const budget = createPublicationWriteBudget(binding, async () => fresh,
    { settleMeasured: true, clock: () => Date.parse(start) });
  const settled = await budget(request("a", 50));
  const uncertain = await budget(request("b", 50));
  const result = settled.settle(40);
  assert.equal(result, settled.settle(42));
  assert.equal(await result, 9);
  assert.equal(await uncertain.settle(undefined), 0);
  assert.deepEqual(db.prepare("SELECT held_rows FROM publication_write_hold ORDER BY batch_sha256").all().map(r => r.held_rows),
    [42, 51]);
  assert.equal(await budget(request("a", 50)), null);
});

test("serving preflight charges unresolved holds and preserves the reserve through rollover", async t => {
  const { db, budget, binding } = fixture(t);
  const now = Date.parse(start);
  await budget(request("a", 35000));
  const sample = { ...fresh, rowsWritten: 35993 };
  const capacity = await servingWriteHeadroom(binding, sample, 25000, now);
  assert.equal(capacity.heldRows, 35001);
  assert.equal(capacity.balance, -994);
  assert.equal(capacity.available, 0);
  assert.equal(await servingWriteHeadroom(binding, sample, 25000, now + 120000), null);
  const tomorrow = { ...fresh, utcDay: "2026-12-03", observedAt: "2026-12-03T00:05:00Z", rowsWritten: 100 };
  assert.equal((await servingWriteHeadroom(binding, tomorrow, 25000, Date.parse(tomorrow.observedAt))).available, 69900);
  assert.equal(db.prepare("SELECT held_rows FROM publication_write_hold").get().held_rows, 35001);
});
