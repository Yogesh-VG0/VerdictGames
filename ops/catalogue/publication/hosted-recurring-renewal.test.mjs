import assert from "node:assert/strict";
import { test } from "node:test";
import { hourlyPlayersCron, matchesSlot } from "../../maintenance-cron/slots.mjs";
import { createRenewalStager, extendScopedWorkerExpiry, nextRenewalWindow, prepareRecurringRenewal,
  renewalOnlyAction, renewalFallbackAction } from "./hosted-recurring-renewal.mjs";

const current = "12345678-aaaa-aaaa-aaaa-123456789abc";
const uploaded = "12345678-bbbb-bbbb-bbbb-123456789abc";
const expiresAt = 1800000000000;
const clock = () => expiresAt - 30 * 60_000;
const marker = "export default {expiresAt:18e11,documents:[]}";
const active = { workerVersion: current, workerContentEtag: "5".repeat(64), expiresAt,
  projectionSha256: "1".repeat(64), sourceControlsSha256: "2".repeat(64) };
const candidate = { active: { workerVersion: "previous" }, successor: active, denied: ["denied"], canaries: {},
  source: { kind: "frozen-projection", complete: true, projectionSha256: active.projectionSha256,
    controlsSha256: active.sourceControlsSha256 } };

test("renewal changes one known expiry marker and rejects unknown or duplicate markers", () => {
  assert.equal(extendScopedWorkerExpiry(marker, expiresAt, expiresAt + 60_000),
    "export default {expiresAt:1800000060000,documents:[]}");
  for (const source of ["export default {}", marker + marker, marker.replace("18e11", "19e11")]) {
    assert.throws(() => extendScopedWorkerExpiry(source, expiresAt, expiresAt + 60_000), /single reviewed expiry/);
  }
  assert.equal(nextRenewalWindow(candidate, clock()).expiresAt, expiresAt + 7 * 86_400_000);
  assert.equal(nextRenewalWindow(candidate, expiresAt - 15 * 60_000), null);
  assert.equal(nextRenewalWindow({ ...candidate, source: { ...candidate.source, kind: "dirty-projection" } }, clock()), null);
});

test("a failed player run can prepare a renewal only from the exact accepted generation", () => {
  const receipt = { target: current, candidate_sha256: "exact-id", accepted_utc: "accepted" };
  assert.equal(renewalOnlyAction(candidate, "exact-id", receipt, clock()), "prepare");
  assert.equal(renewalOnlyAction(candidate, "other-id", receipt, clock()), null);
  assert.equal(renewalOnlyAction(candidate, "exact-id", null, clock()), null);
  assert.equal(renewalOnlyAction(candidate, "exact-id", { ...receipt, target: uploaded }, clock()), null);
  assert.equal(renewalOnlyAction(candidate, "exact-id", receipt, expiresAt - 15 * 60_000), null);

  const queued = { kind: 'renewal', from: clock() - 1, until: clock() + 1 };
  assert.equal(renewalOnlyAction(queued, "different renewal ID", null, clock()), "activate");
  assert.equal(renewalOnlyAction(queued, "different renewal ID", null, queued.until), null);
});

test("the December expiry has two owned hourly opportunities and retains the close boundary", () => {
  const expiry = Date.parse("2026-12-19T00:00:00Z");
  const release = { ...candidate, successor: { ...active, expiresAt: expiry } };
  const acceptance = { target: current, candidate_sha256: "accepted-id", accepted_utc: "accepted" };
  const slots = ["2026-12-18T22:13:00Z", "2026-12-18T23:13:00Z"].map(Date.parse);
  for (const slot of slots) {
    assert.ok(matchesSlot(hourlyPlayersCron, slot));
    assert.equal(renewalOnlyAction(release, "accepted-id", acceptance, slot), "prepare");
    assert.equal(renewalOnlyAction(release, "unaccepted-id", acceptance, slot), null);
  }
  assert.equal(nextRenewalWindow(release, Date.parse("2026-12-18T21:13:00Z")), null);
  assert.equal(nextRenewalWindow(release, expiry - 15 * 60_000), null);
});

test("the single-Worker scheduler never prepares or activates a paired release", async () => {
  for (const pairing of [{ servingRollback: { release: active } },
    { scopedWithdrawalRecovery: active }]) {
    const paired = { ...candidate, ...pairing, kind: 'renewal', from: clock() - 1, until: clock() + 1 };
    const control = { prepare() { assert.fail('Paired release must stop before reading a single-Worker claim'); } };
    assert.equal(nextRenewalWindow(paired, clock()), null);
    assert.equal(await renewalFallbackAction(paired, 'exact-id', control, clock()), null);
    const forbidden = () => assert.fail('Paired release must not use the single-Worker publisher');
    assert.equal(await prepareRecurringRenewal({ candidate: paired, clock, control,
      hold: forbidden, verifyActive: forbidden, stage: forbidden, enqueue: forbidden }), null);
  }
});

function cloudFixture({ races = false, redirect = false } = {}) {
  const bindings = [{ name: "ASSETS", type: "assets" },
    { name: "PUBLICATION_EXPIRES_AT", type: "plain_text", text: String(expiresAt) },
    { name: "SCOPED_SITEMAP_PUBLIC_API_KEY", type: "secret_text" },
    { name: "VISIBILITY", type: "d1", id: uploaded }];
  const version = { number: 12, resources: { bindings, script: { etag: active.workerContentEtag },
    script_runtime: { assets: { raw_run_worker_first: true, serve_directly: false, html_handling: "none", base_path: "/" },
      compatibility_date: "2026-12-01", usage_model: "standard" } } };
  let latest = current;
  let uploads = 0;
  const has = (result) => Response.json({ success: true, result });
  return { uploads: () => uploads, accountId: "a".repeat(32), workerName: "verdictgames-offline-scoped-preview",
    readToken: "read-test", writeToken: "write-test",
    cloud: { readDeployment: async () => current, readVersion: async id => id === current ? version :
      { number: races ? 14 : 13, resources: { script: { etag: "9".repeat(64) },
        bindings: [{ type: "assets", name: "ASSETS" }] } } },
    send: async (input, options) => {
      const path = new URL(input).pathname.split("/").at(-1);
      assert.equal(options.redirect, "manual");
      if (options.method === "POST") {
        assert.equal(path, "versions");
        assert.equal(new URL(input).searchParams.get("bindings_inherit"), "strict");
        assert.equal(options.headers.Authorization, "Bearer write-test");
        const data = JSON.parse(options.body.get("metadata"));
        assert.equal(data.keep_assets, true);
        assert.equal(data.assets.config.run_worker_first, true);
        assert.deepEqual(data.bindings.find(x => x.name === "ASSETS"), { type: "assets", name: "ASSETS" });
        assert.deepEqual(data.bindings.find(x => x.type === "inherit"), { name: "SCOPED_SITEMAP_PUBLIC_API_KEY", type: "inherit" });
        assert.match(await options.body.get("scoped-expiry-worker.js").text(), /expiresAt:1800000060000/);
        latest = uploaded;
        uploads++;
        return has({ id: uploaded });
      }
      assert.equal(options.headers.Authorization, "Bearer read-test");
      if (path === "versions") return has({ items: [{ id: latest }] });
      assert.equal(path, "v2");
      if (redirect) return new Response(null, { status: 302 });
      const modules = new FormData();
      modules.set("scoped-expiry-worker.js", new Blob([marker]), "scoped-expiry-worker.js");
      modules.set("scoped-expiry-worker.js.map", new Blob(["{}"]), "scoped-expiry-worker.js.map");
      return new Response(modules);
    },
  };
}

test("expiry preparation uploads a version only and requires consecutive asset ancestry", async () => {
  const fixture = cloudFixture();
  const staged = await createRenewalStager(fixture)(active, expiresAt + 60_000);
  assert.equal(staged.workerVersion, uploaded);
  assert.equal(fixture.uploads(), 1);
  await assert.rejects(createRenewalStager(fixture)(active, expiresAt + 60_000), /no longer both deployed and the latest/);
  assert.equal(fixture.uploads(), 1);
  await assert.rejects(createRenewalStager(cloudFixture({ races: true }))(active, expiresAt + 60_000), /did not directly follow/);
  const redirect = cloudFixture({ redirect: true });
  await assert.rejects(createRenewalStager(redirect)(active, expiresAt + 60_000), /HTTP 302/);
  assert.equal(redirect.uploads(), 0);
});

test("hosted renewal uses exact acceptance, current source proof and a durable quota hold", async () => {
  let accepted = { target: current, candidate_sha256: "signed-id", accepted_utc: "checked" };
  const calls = [];
  const routingVersion = "dpl_currentLive";
  const args = { candidate, id: "signed-id", envelope: { signature: "queued-signature" }, clock,
    control: { prepare: () => ({ bind: () => ({ first: async () => accepted }) }) },
    hold: permit => ({ ...permit, rows: permit.writes, deadline: expiresAt }),
    verifyActive: async proof => {
      assert.equal(proof.source, candidate.source);
      calls.push("source");
      return routingVersion;
    },
    stage: async (previous, newExpiry) => {
      assert.deepEqual(previous, { ...active, routingVersion });
      calls.push("upload");
      return { ...previous, expiresAt: newExpiry, workerVersion: uploaded };
    },
    enqueue: async (draft, expectedPrevious) => {
      assert.equal(expectedPrevious, "queued-signature");
      assert.equal(draft.successor.workerVersion, uploaded);
      assert.equal(draft.active.routingVersion, routingVersion);
      assert.equal(draft.successor.routingVersion, routingVersion);
      assert.equal(draft.source, candidate.source);
      return calls.push("enqueue");
    } };
  await prepareRecurringRenewal(args);
  assert.deepEqual(calls.splice(0), ["source", "upload", "enqueue"]);
  await assert.rejects(prepareRecurringRenewal({ ...args, hold: () => null }), /outside its budget/);
  assert.deepEqual(calls.splice(0), ["source"]);
  await assert.rejects(prepareRecurringRenewal({ ...args, verifyActive: () => { throw new Error("controls drifted"); } }), /drifted/);
  await assert.rejects(prepareRecurringRenewal({ ...args, verifyActive: () => null }), /verified live Vercel release/);
  assert.deepEqual(calls, []);
  accepted = { ...accepted, accepted_utc: null };
  await assert.rejects(prepareRecurringRenewal(args), /prior durable acceptance/);
});

test('backup slot can prepare the next week after accepted renewal without replaying the expired slot', async () => {
  const week = 7 * 86400000;
  const previous = { ...candidate, kind: 'renewal', from: clock() - week, until: clock() - week + 1000 };
  let reads = 0;
  const receipt = { target: current, candidate_sha256: 'exact', accepted_utc: 'accepted' };
  const control = { prepare(sql, bound) {
    assert.equal(bound, 8);
    assert.match(sql, /WHERE predecessor=\?/);
    return { bind(key) {
      assert.equal(key, previous.active.workerVersion);
      return { first() { reads++; return receipt; } };
    } };
  } };
  const slot = (now, id='exact') => renewalFallbackAction(previous, id, control, now);
  assert.equal(await slot(previous.from), 'activate');
  assert.equal(await slot(previous.until), null);
  assert.equal(await slot(expiresAt - 900000), null);
  assert.equal(reads, 0);
  assert.equal(await slot(clock()), 'prepare');
  assert.equal(await slot(clock(), 'wrong'), null);
  receipt.accepted_utc = null;
  assert.equal(await slot(clock()), null);
  assert.equal(reads, 3);
  assert.equal(renewalOnlyAction(previous, 'exact', null, clock()), null);
});
