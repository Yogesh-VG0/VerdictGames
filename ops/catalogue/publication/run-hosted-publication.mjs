import assert from "node:assert/strict";
import { createWithdrawalLedger } from "../database/withdrawal-ledger.mjs";
import { createPublicationD1, publicationCanaries, publicationSourceAddress, readPublicationQuota, readPublicationSourceControls, readVercelPublicationToken,
  verifyPublicationRouting, verifyPublicationSource, verifyStagedWorker } from "./hosted-publication-adapters.mjs";
import { openHostedPublication, publicationSignature, runHostedPublication } from "./hosted-publication.mjs";
import { createRenewalStager, prepareRecurringRenewal } from "./hosted-recurring-renewal.mjs";
import { enqueueHostedPublication } from "./prepare-hosted-publication.mjs";
import { createPublicationWriteBudget } from "./publication-write-budget.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { createScopedRenewalCloudflare, verifyScopedRenewal } from "./renew-scoped-publication.mjs";

const workerName = "verdictgames-offline-scoped-preview";
const sourceMaxMs = 5 * 60_000;
let phase = "hosted identity";

function unpackConfig(value) {
  if (!value?.trim()) throw new Error("Protected publisher configuration is missing");
  try { return JSON.parse(value.replace(/^\uFEFF/, "").trim()); }
  catch { throw new Error("Protected publisher configuration is invalid JSON"); }
}

async function openSource(config, env) {
  phase = "restricted source connection";
  const address = publicationSourceAddress(env.CATALOGUE_PUBLISHER_SOURCE_URL, config.sourceProjectRef, config.sourceSessionPoolerHost);
  const ca = env.CATALOGUE_PUBLISHER_SOURCE_CA;
  const { default: postgres } = await import("postgres");
  return postgres(address, { max: 1, connect_timeout: 4, idle_timeout: 2, prepare: false,
    ssl: { rejectUnauthorized: true, ...(ca && { ca }) }, connection: { application_name: "verdict-hosted-publication-proof" } });
}

async function run(env, allowPreparation = true) {
  const mode = env.CATALOGUE_PUBLISHER_MODE;
  assert.ok(["verify", "verify-config", "apply"].includes(mode) && env.GITHUB_ACTIONS === "true" &&
    env.GITHUB_REPOSITORY === "Yogesh-VG0/VerdictGames" && env.GITHUB_REF === "refs/heads/main" &&
    env.GITHUB_RUN_ATTEMPT === "1", "Publisher requires a first-attempt canonical hosted job");
  phase = "protected configuration";
  const config = unpackConfig(env.CATALOGUE_PUBLISHER_CONFIG);
  assert.ok(config && config.visibilityDatabaseId !== config.catalogueDatabaseId &&
    config.workerName === workerName, "Missing exact production bindings");
  const { accountId, visibilityDatabaseId, catalogueDatabaseId } = config;
  const readToken = env.CATALOGUE_PUBLISHER_CF_READ_TOKEN?.trim();
  assert.match(readToken ?? "", /^[A-Za-z0-9_-]{20,}$/, "Protected Cloudflare read credential has an invalid format");
  const writeToken = mode === "apply" ? env.CATALOGUE_PUBLISHER_D1_WRITE_TOKEN?.trim() : undefined;
  const control = createPublicationD1({ accountId, databaseId: visibilityDatabaseId, readToken, writeToken });
  const catalogue = createPublicationD1({ accountId, databaseId: catalogueDatabaseId, readToken, writeToken });
  const cloud = createScopedRenewalCloudflare({ accountId, workerName, visibilityDatabaseId,
    workerToken: mode === "apply" ? env.CATALOGUE_PUBLISHER_WORKER_WRITE_TOKEN?.trim() : undefined, workerReadToken: readToken,
    ledgerReadToken: readToken });
  const quota = () => readPublicationQuota({ ...config, analyticsToken: readToken, billingToken: readToken });
  if (mode === "verify-config") {
    phase = "protected publisher credentials and pinned incumbent routing";
    const key = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? "", "base64");
    try { publicationSignature("credential-format-check", key); } finally { key.fill(0); }
    assert.ok(config.incumbentRoutingVersion?.startsWith("dpl_"), "Pinned Vercel deployment is missing");
    phase = "Vercel private integration readback";
    const vercelToken = await readVercelPublicationToken(config, env.CATALOGUE_PUBLISHER_VERCEL_CLIENT_SECRET);
    const sql = await openSource(config, env);
    try {
      phase = "protected publisher connection readback";
      const [source, , certificate, usage] = await Promise.all([readPublicationSourceControls(sql),
        verifyPublicationRouting(config, vercelToken,
          { routingVersion: config.incumbentRoutingVersion }), cloud.readLedger(), quota()]);
      assert.ok(source.restricted && certificate.generation &&
        certificate.generation === certificate.manifestSha256 && certificate.pending === 0,
      "The protected source controls or visibility certificate did not verify");
      return { outcome: "protected-read-connections-verified", accountWrites: usage.rowsWritten, epoch: certificate.epoch };
    } finally {
      await sql.end({ timeout: 1 });
    }
  }
  phase = "D1 candidate readback";
  const queued = await control.prepare("SELECT candidate_sha256,body,signature FROM hosted_publication_candidate WHERE slot=?").bind(1).first();
  if (!queued) {
    if (mode === "apply") return { outcome: "no-candidate" };
    phase = "Cloudflare deployment, certificate and quota readback";
    const [version, certificate, usage] = await Promise.all([cloud.readDeployment(), cloud.readLedger(), quota()]);
    assert.ok(version && certificate.generation && certificate.generation === certificate.manifestSha256 && certificate.pending === 0,
      "The incumbent deployment or certificate cannot be verified");
    const deployed = await cloud.readVersion(version);
    assert.ok(deployed.resources?.script?.handlers?.includes("fetch"), "Incumbent Worker version is unavailable");
    return { outcome: "provider-readback-verified", workerVersion: version, epoch: certificate.epoch, accountWrites: usage.rowsWritten };
  }
  phase = "signed candidate verification";
  const key = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? "", "base64");
  let opened;
  try { opened = openHostedPublication(queued, key); } finally { key.fill(0); }
  const { candidate, id } = opened;
  const { active, successor, kind } = candidate;
  assert.ok(config.vercelProjectId?.startsWith("prj_"), "Candidate verification needs the pinned Vercel project");
  assert.equal(candidate.source?.projectRef, config.sourceProjectRef, "Candidate belongs to a different source project");
  if (mode === "apply" && Date.now() < candidate.from) return { outcome: "outside-window" };
  const ledger = createWithdrawalLedger(control);
  const hold = createPublicationWriteBudget(control, quota, { protectedWrites: 50_000 });
  phase = "Vercel private integration readback";
  const vercelToken = await readVercelPublicationToken(config, env.CATALOGUE_PUBLISHER_VERCEL_CLIENT_SECRET);
  const sql = await openSource(config, env);
  try {
    const probes = publicationCanaries(config, candidate.canaries);
    const routing = release => verifyPublicationRouting(config, vercelToken, release);
    const evidence = {
      async read() {
        const [current, source, staged, routingVersion, withdrawalPathsPassed, canonicalReadsPassed, state] = await Promise.all([
          cloud.readLedger(), verifyPublicationSource(candidate, sql, control), verifyStagedWorker(cloud, successor, config),
          routing(active), probes.checkDenials(), kind === "renewal" ? probes.checkVisible(active) : null, ledger.publicationState(),
        ]);
        assert.deepEqual([...state.denied].sort(), [...candidate.denied].sort(), "Live deny inventory differs from signed candidate");
        assert.ok(state.epoch === current.epoch && state.pending === 0, "Visibility changed during preflight");
        return { ledger: current, source, staged, ingress: {
          checkedAt: Date.now(), routingVersion, withdrawalPathsPassed, canonicalReadsPassed,
        } };
      },
      async verifyGeneration(_candidate, proofs) {
        const now = Date.now();
        assert.ok(Object.values(proofs).every(item => item.checkedAt <= now && now - item.checkedAt <= sourceMaxMs) &&
          proofs.ledger.epoch === successor.epoch && proofs.ledger.generation === active.generation && proofs.ledger.pending === 0 &&
          proofs.source.projectionSha256 === successor.projectionSha256 && proofs.staged.workerVersion === successor.workerVersion &&
          proofs.ingress.routingVersion === successor.routingVersion && proofs.ingress.withdrawalPathsPassed === true,
        "Generation source, route or visibility evidence is stale or mismatched");
        const [row, state] = await Promise.all([catalogue.prepare("SELECT receipt FROM dirty_publication_receipt WHERE slot=?")
          .bind(1).first(), ledger.publicationState()]);
        const data = JSON.parse(row?.receipt ?? "null");
        const { manifest } = candidate.plan;
        assert.ok(data?.projectionDigest === successor.projectionSha256 && data.visibleIdentitySha256 === manifest.visibleIdentitySha256 &&
          migrationDigest(data) === manifest.artifacts.d1 && state.epoch === successor.epoch && state.pending === 0,
        "Live D1 artifact does not match the certified generation");
      },
      async verifyProduction(release) {
        const [routes, denials, sitemap, state] = await Promise.all([
          probes.checkVisible(release), probes.checkDenials(), probes.checkSitemap(release), cloud.readLedger(), routing(release),
        ]);
        return routes && denials && sitemap && state.epoch === release.epoch && state.generation === release.generation &&
          state.manifestSha256 === release.generation && state.pending === 0;
      },
      async canRestoreWorker(release) {
        const [sameRoute, denied] = await Promise.all([routing(release), probes.checkDenials()]);
        return sameRoute === release.routingVersion && denied;
      },
    };
    if (mode === "apply" && allowPreparation && env.CATALOGUE_AUTO_RENEWAL === "true" &&
        await cloud.readDeployment() === successor.workerVersion) {
      phase = "recurring renewal preparation";
      const prepared = await prepareRecurringRenewal({ candidate, id, envelope: queued, control, hold,
        verifyActive: async proof => {
          const [source, , production, state] = await Promise.all([
            verifyPublicationSource(proof, sql, control), verifyStagedWorker(cloud, successor, config),
            evidence.verifyProduction(successor), ledger.publicationState(),
          ]);
          assert.ok(source.restrictionsActive && production && state.pending === 0 &&
            state.epoch === successor.epoch && migrationDigest([...state.denied].sort()) === migrationDigest([...proof.denied].sort()),
          "The accepted catalogue or withdrawal fence changed before recurring renewal");
        },
        stage: (release, expiresAt) => createRenewalStager({ accountId, workerName, readToken,
          writeToken: env.CATALOGUE_PUBLISHER_WORKER_WRITE_TOKEN?.trim(), cloud })(release, expiresAt),
        enqueue: async (draft, expectedPrevious) => {
          const body = JSON.stringify(draft);
          const signingKey = Buffer.from(env.CATALOGUE_PUBLISHER_SIGNING_KEY ?? "", "base64");
          try {
            const envelope = { body, signature: publicationSignature(body, signingKey) };
            return await enqueueHostedPublication({ envelope, ...openHostedPublication(envelope, signingKey),
              control, cloud, hold, config, expectedPrevious });
          } finally { signingKey.fill(0); }
        },
      });
      if (prepared) return { ...prepared, outcome: "renewal-candidate-prepared" };
    }
    if (mode === "verify") {
      phase = "candidate preflight";
      const [proofs, budget, worker] = await Promise.all([evidence.read(), quota(), cloud.readDeployment()]);
      assert.equal(worker, active.workerVersion, "Incumbent Worker is different");
      if (kind === "renewal") verifyScopedRenewal(active, successor, proofs);
      else await evidence.verifyGeneration(candidate, proofs);
      return { outcome: "preflight-verified", kind, accountWrites: budget.rowsWritten, candidateSha256: id };
    }
    phase = "durable publication transition";
    return await runHostedPublication({ candidate, id, control, catalogue, ledger, hold, cloud, evidence });
  } finally {
    await sql.end({ timeout: 1 });
  }
}

try {
  const result = await run(process.env);
  console.log(JSON.stringify(result));
  if (result.outcome === "renewal-candidate-prepared") console.log(JSON.stringify(await run(process.env, false)));
} catch (error) {
  // Provider errors can carry request details. Keep hosted logs to the reviewed
  // assertion messages and HTTP status summaries.
  const known = error?.code === "ERR_ASSERTION" || /^(?:[\w ]+ returned HTTP \d+|Protected publisher configuration is (?:missing|invalid JSON))$/.test(error?.message ?? "");
  const type = ["TypeError", "SyntaxError", "Error", "AbortError", "TimeoutError"].includes(error?.name) ? error.name : "provider error";
  const diagnostic = known ? error.message.split("\n")[0] : `Unexpected ${type}; inspect the durable transition before retrying.`;
  console.error(`${phase}: ${diagnostic}`);
  process.exitCode = 1;
}
