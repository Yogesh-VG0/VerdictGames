import assert from "node:assert/strict";
import { test } from "node:test";
import { createScopedRenewalCloudflare, renewScopedPublication, verifyScopedRenewal } from "./renew-scoped-publication.mjs";

const now = Date.parse("2026-12-11T23:00:00Z");
const active = {
  workerVersion: "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa", generation: "a".repeat(64),
  assetSha256: "b".repeat(64), sitemapSha256: "c".repeat(64), projectionSha256: "d".repeat(64),
  sourceControlsSha256: "e".repeat(64), routingVersion: "dpl_fixture", epoch: 14,
  expiresAt: Date.parse("2026-12-12T00:00:00Z"),
};
const successor = { ...active, workerVersion: "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb",
  expiresAt: Date.parse("2026-12-19T00:00:00Z") };
const evidence = {
  ledger: { checkedAt: now, epoch: active.epoch, pending: 0, generation: active.generation,
    manifestSha256: active.generation },
  source: { checkedAt: now, generation: active.generation, projectionSha256: active.projectionSha256,
    controlsSha256: active.sourceControlsSha256, restrictionsActive: true },
  staged: { ...successor, checkedAt: now, workerFirst: true },
  ingress: { checkedAt: now, routingVersion: active.routingVersion, canonicalReadsPassed: true, withdrawalPathsPassed: true },
};

test("an expiry renewal is bound to unchanged visibility, source, routes and immutable sitemap bytes", () => {
  verifyScopedRenewal(active, successor, evidence, now);
  assert.throws(() => verifyScopedRenewal(active, { ...successor, sitemapSha256: "0".repeat(64) }, evidence, now),
    /changes the certified release/);
  assert.throws(() => verifyScopedRenewal(active, { ...successor, expiresAt: successor.expiresAt + 1 }, evidence, now),
    /expiry budget/);
  for (const [name, patch, error] of [
    ["ledger", { epoch: 15 }, /visibility certificate/],
    ["ledger", { pending: 1 }, /pending withdrawals/],
    ["source", { checkedAt: now - 301_000 }, /Stale or missing/],
    ["source", { controlsSha256: "0".repeat(64) }, /alternate-path protections/],
    ["staged", { workerFirst: false }, /Staged Worker or sitemap/],
    ["ingress", { withdrawalPathsPassed: false }, /withdrawal checks/],
  ]) {
    assert.throws(() => verifyScopedRenewal(active, successor,
      { ...evidence, [name]: { ...evidence[name], ...patch } }, now), error);
  }
});

test("earlier recurring activation requires fresh evidence and keeps the existing expiry extension cap", () => {
  const early = active.expiresAt - 107 * 60_000;
  const currentEvidence = Object.fromEntries(Object.entries(evidence).map(([name, value]) =>
    [name, { ...value, checkedAt: early }]));
  verifyScopedRenewal(active, successor, currentEvidence, early);
  assert.throws(() => verifyScopedRenewal(active, successor, evidence, early), /Stale or missing/);
  assert.throws(() => verifyScopedRenewal(active, successor, currentEvidence, active.expiresAt - 151 * 60_000), /expiry budget/);
  assert.throws(() => verifyScopedRenewal(active, successor, currentEvidence, active.expiresAt - 15 * 60_000), /expiry budget/);
});

test("one durable claim allows exact live readback after a lost provider response", async () => {
  let installed = active.workerVersion;
  let claims = 0;
  let promotions = 0;
  const args = { active, successor, now: () => now, readEvidence: async () => evidence,
    readDeployment: async () => installed,
    claim: async transition => { assert.equal(transition.generation, active.generation); return ++claims === 1; },
    promote: async version => { ++promotions; installed = version; throw new Error("ambiguous transport"); },
    verifyProduction: async version => version.workerVersion === installed,
  };
  const first = await renewScopedPublication(args);
  assert.deepEqual(await renewScopedPublication(args), first);
  assert.equal(first.workerVersion, successor.workerVersion);
  assert.equal(claims, 1);
  assert.equal(promotions, 1);
  installed = active.workerVersion;
  await assert.rejects(renewScopedPublication(args), /already claimed/);
  assert.equal(promotions, 1);
});

test("visibility drift after claiming prevents deployment", async () => {
  const refreshed = { ...evidence, ledger: { ...evidence.ledger, epoch: active.epoch + 1 } };
  let reads = 0;
  await assert.rejects(renewScopedPublication({ active, successor, now: () => now,
    readEvidence: async () => ++reads === 1 ? evidence : refreshed,
    readDeployment: async () => active.workerVersion, claim: async () => true,
    promote: async () => assert.fail("must never submit changed visibility"),
  }), /visibility certificate/);
});

test("Cloudflare readback separates credentials and refuses split routing or unmetered ledger results", async () => {
  const requests = [];
  let split = true;
  let rowsWritten = 1;
  const cloudflare = createScopedRenewalCloudflare({ accountId: "1".repeat(32), workerName: "scoped-test",
    visibilityDatabaseId: active.workerVersion, workerToken: "worker-fixture", ledgerReadToken: "read-fixture",
    now: () => now, send: async (url, init) => {
      requests.push({ url, ...init });
      assert.equal(new URL(url).hostname, "api.cloudflare.com");
      assert.equal(init.redirect, "manual");
      const version = { percentage: 100, version_id: active.workerVersion };
      const request = new URL(url);
      if (request.pathname.endsWith("/deployments") && init.method === "GET") {
        assert.ok(['1','3'].includes(request.searchParams.get('per_page')));
        return Response.json({ success: true, result: { deployments: [{
          id: successor.workerVersion, created_on: new Date(now).toISOString(),
          versions: split ? [version, version] : [version],
        }] } });
      }
      const receipt = { ...evidence.ledger };
      delete receipt.checkedAt;
      if (url.includes("/d1/database/")) {
        assert.equal(init.headers.Authorization, "Bearer read-fixture");
        assert.match(JSON.parse(init.body).sql.trim(), /^SELECT /);
        return Response.json({ success: true, result: [{ success: true, meta: { rows_written: rowsWritten }, results: [receipt] }] });
      }
      assert.equal(init.headers.Authorization, "Bearer worker-fixture");
      assert.deepEqual(JSON.parse(init.body).versions, [{ percentage: 100, version_id: successor.workerVersion }]);
      return Response.json({ success: true, result: {} });
    },
  });
  assert.equal(await cloudflare.readDeployment(), null);
  await assert.rejects(cloudflare.readDeploymentHistory(), /ambiguous version/);
  split = false;
  assert.equal(await cloudflare.readDeployment(), active.workerVersion);
  assert.deepEqual(await cloudflare.readDeploymentHistory(),
    [{ id: successor.workerVersion, version: active.workerVersion, createdAt: now, operation: null }]);
  await assert.rejects(cloudflare.readLedger(), /No complete read-only visibility receipt/);
  rowsWritten = 0;
  assert.deepEqual(await cloudflare.readLedger(), evidence.ledger);
  await cloudflare.promote(successor.workerVersion);
  assert.equal(requests.length, 7);
});

test("hosted ledger reads book capacity before transport and settle reported reads", async () => {
  const events = [];
  let admitted = false;
  let rowsRead = 3;
  const cloudflare = createScopedRenewalCloudflare({ accountId: "1".repeat(32), workerName: "scoped-test",
    visibilityDatabaseId: active.workerVersion, workerReadToken: "worker-fixture", ledgerReadToken: "read-fixture",
    now: () => now,
    readBudget: { book(limit) {
      if (!admitted) throw new Error("budget deferred");
      events.push("book");
      return observed => {
        events.push("settle");
        assert.ok(Number.isSafeInteger(observed) && observed <= limit, "incomplete read metering");
      };
    } },
    send: async () => {
      events.push("send");
      return Response.json({ success: true, result: [{ success: true, meta: { rows_written: 0, rows_read: rowsRead },
        results: [evidence.ledger] }] });
    },
  });
  await assert.rejects(cloudflare.readLedger(), /budget deferred/);
  assert.deepEqual(events, []);
  admitted = true;
  assert.deepEqual(await cloudflare.readLedger(), evidence.ledger);
  assert.deepEqual(events, ["book", "send", "settle"]);
  rowsRead = undefined;
  await assert.rejects(cloudflare.readLedger(), /incomplete read metering/);
});
