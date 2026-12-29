import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import worker from "../edge/precomputed-browse-worker.mjs";
import { readWindow } from "../edge/read-admission.mjs";

const origin = "https://browse.account.workers.dev";
const key = "b".repeat(64);
const generation = "a".repeat(64);

test("serves exact prepared page bytes only while the generation, expiry and visibility all verify", async t => {
  // The live read budget closes two minutes before UTC midnight. Exercise
  // that boundary explicitly, independent of when the hosted runner starts.
  let clock = Date.parse("2026-12-28T23:57:59Z");
  t.mock.method(Date, "now", () => clock);
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE browse_snapshot(sort TEXT PRIMARY KEY, generation TEXT, total INTEGER, exact INTEGER, expires_at INTEGER);\n" +
    "CREATE TABLE browse_card(sort TEXT,rank INTEGER,card TEXT,PRIMARY KEY(sort,rank))");
  db.prepare("INSERT INTO browse_snapshot VALUES ('relevance',?,1,1,?)").run(generation, Date.now() + 60_000);
  db.prepare("INSERT INTO browse_card VALUES ('relevance',1,?)").run(JSON.stringify({ id: "demo", slug: "demo", title: "Demo" }));
  let visibility = true;
  let ledgerReads = 0;
  let reads = 26;
  let closed = false;
  const rate = { limit: async () => ({ success: true }) };
  const env = { CATALOGUE_SERVICE_ORIGIN: origin, BROWSE_GENERATION: generation, PUBLIC_VISIBILITY_GENERATION: "c".repeat(64),
    CATALOGUE_BURST: rate, CATALOGUE_CLIENT_BURST: rate, PROBE_KEY: key,
    VISIBILITY: { prepare: () => ({ bind: () => ({ first: async () => { ledgerReads++; return visibility ? { permitted: 1 } : null; } }) }) },
    READ_ADMISSION: { getByName: () => ({ reserve: async () => ({ ok: true, start: readWindow(Date.now()).start, hold: 1000 }),
      close: async () => { closed = true; } }) },
    CATALOGUE: { prepare: sql => ({ bind: (...params) => ({ all: async () => ({ success: true, meta: { rows_read: reads },
      results: db.prepare(sql).all(...params) }) }) }) } };
  const read = (query = "", proof = key) => worker.fetch(new Request(`${origin}/api/internal/catalogue${query}`,
    { headers: { Authorization: `Bearer ${proof}` } }), env);

  const result = await read("?page=1");
  assert.equal(result.headers.get("X-Verdict-Catalogue-Generation"), generation);
  assert.equal(result.headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual((await result.json()).data.items, [{ id: "demo", slug: "demo" }]);
  assert.equal(ledgerReads, 2);
  assert.equal((await read("?page=1", "wrong")).status, 404);
  assert.equal((await read("?q=other")).status, 400);
  assert.equal((await read("?sort=trending")).status, 400);
  assert.equal((await read("?page=1&page=2")).status, 400);

  visibility = false;
  assert.equal((await read()).status, 503);
  visibility = true;
  reads = 1001;
  assert.equal((await read()).status, 503);
  assert.equal(closed, true);
  reads = 26;
  clock += 1000;
  assert.equal(readWindow(clock), null);
  assert.equal((await read()).status, 503);
  clock = Date.parse("2026-12-29T00:00:00Z");
  assert.ok(readWindow(clock));
  assert.equal((await read()).status, 503);
  db.prepare("UPDATE browse_snapshot SET expires_at=?").run(Date.now() + 60_000);
  assert.equal((await read()).status, 200);
  db.prepare("UPDATE browse_snapshot SET expires_at=?").run(Date.now() - 1);
  assert.equal((await read()).status, 503);
});
