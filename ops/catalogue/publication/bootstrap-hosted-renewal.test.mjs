import assert from "node:assert/strict";
import { test } from "node:test";
import { initialRenewalWindow, prepareInitialHostedRenewal } from "./bootstrap-hosted-renewal.mjs";

const reviewedAt = Date.parse("2026-12-03T07:00:00Z");
const expiry = Date.parse("2026-12-12T00:00:00Z");
const certificate = "a".repeat(64);
const control = "b".repeat(64);
const active = { workerVersion: "10000000-0000-4000-8000-000000000000", workerContentEtag: "d".repeat(64),
  generation: certificate, assetSha256: "e".repeat(64), sitemapSha256: "f".repeat(64), expiresAt: expiry, epoch: 0 };
const staged = { ...active, workerVersion: "20000000-0000-4000-8000-000000000000", workerContentEtag: "1".repeat(64),
  expiresAt: expiry + 7 * 24 * 60 * 60_000 };
const intent = { active, staged, sourceControlsSha256: control, projectionSha256: "2".repeat(64), reviewedAt,
  canaries: { visible: ["/game/demo", "/developers/demo"], denied: ["/game/excluded"] } };

function fixture() {
  const inputs = { route: { routingVersion: "dpl_current123", origin: "https://example.vercel.app" },
    state: { generation: certificate, manifestSha256: certificate, epoch: 0, pending: 0 }, deny: true, routingReads: 0 };
  const cloud = {
    readDeployment: async () => active.workerVersion,
    readLedger: async () => ({ ...inputs.state }),
    readVersion: async () => ({ resources: { script: { etag: active.workerContentEtag },
      script_runtime: { assets: { raw_run_worker_first: true, serve_directly: false } },
      bindings: [{ name: "PUBLIC_CATALOGUE_GENERATION", type: "plain_text", text: certificate },
        { name: "VISIBILITY", type: "d1", id: "visibility" }, { name: "ASSETS", type: "assets" }] } }),
  };
  const ledger = { publicationState: async () => ({ epoch: inputs.state.epoch, pending: inputs.state.pending, denied: [] }) };
  const adapters = {
    readPublicationSourceControls: async () => ({ restricted: true, sha256: control }),
    publicationCanaries: () => ({ checkDenials: async () => inputs.deny, checkVisible: async () => true, checkSitemap: async () => true }),
    verifyPublicationRouting: async () => { inputs.routingReads++; return { ...inputs.route }; },
    verifyStagedWorker: async () => true,
  };
  return { inputs, adapters, args: { intent, cloud, ledger, adapters,
    config: { sourceProjectRef: "project", visibilityDatabaseId: "visibility" },
    now: () => Date.parse("2026-12-03T08:00:00Z") } };
}

test("verifies an initial intent early and seals only the reviewed source and actual Vercel release", async () => {
  const { inputs, args } = fixture();
  const candidate = await prepareInitialHostedRenewal(args);
  assert.equal(candidate.active.routingVersion, "dpl_current123");
  assert.equal(candidate.successor.routingVersion, candidate.active.routingVersion);
  assert.equal(candidate.source.sealedAt, reviewedAt);
  assert.equal(inputs.routingReads, 2);
  assert.deepEqual(candidate.denied, []);
  assert.equal(new Date(candidate.from).toISOString(), "2026-12-11T22:30:00.000Z");
  assert.equal(new Date(candidate.until).toISOString(), "2026-12-11T23:45:00.000Z");
});

test("rejects unreviewed timing, changed artifacts, withdrawal drift and changed source controls", async () => {
  assert.throws(() => initialRenewalWindow({ ...intent, reviewedAt: expiry }), /newer/);
  assert.throws(() => initialRenewalWindow({ ...intent, staged: { ...staged, assetSha256: "3".repeat(64) } }), /invalid/);
  const { inputs, adapters, args } = fixture();
  inputs.deny = false;
  await assert.rejects(prepareInitialHostedRenewal(args), /withdrawals/);
  inputs.deny = true;
  inputs.state.epoch = 1;
  await assert.rejects(prepareInitialHostedRenewal(args), /changed/);
  inputs.state.epoch = 0;
  adapters.readPublicationSourceControls = async () => ({ restricted: true, sha256: "0".repeat(64) });
  await assert.rejects(prepareInitialHostedRenewal(args), /changed/);
});

test("rechecks production routing before constructing a candidate", async () => {
  const { args, adapters } = fixture();
  adapters.verifyPublicationRouting = async (_config, _token, expected) => ({ routingVersion: expected ? "dpl_newRelease12" : "dpl_current123" });
  await assert.rejects(prepareInitialHostedRenewal(args), /Vercel changed/);
});
