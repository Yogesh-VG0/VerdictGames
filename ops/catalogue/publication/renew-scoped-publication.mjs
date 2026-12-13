import assert from "node:assert/strict";

const sha = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const minute = 60_000;
// One primary-key row, one certificate lookup and two pending-only indexes.
const ledgerReadEnvelope = 64;
export const recurringRenewalLeadMs = 150 * minute;
const digestFields = ["generation", "assetSha256", "sitemapSha256", "projectionSha256", "sourceControlsSha256"];

export function createScopedRenewalCloudflare({ accountId, workerName, visibilityDatabaseId,
  workerToken, workerReadToken = workerToken, ledgerReadToken, readBudget, send = fetch, now = Date.now }) {
  assert.ok(/^[a-f0-9]{32}$/.test(accountId ?? "") && /^[a-z0-9-]{1,63}$/.test(workerName ?? "") &&
    uuid.test(visibilityDatabaseId ?? "") && workerReadToken && ledgerReadToken,
  "Incomplete Cloudflare renewal configuration");
  const account = `https://api.cloudflare.com/client/v4/accounts/${accountId}`;
  const deployments = `/workers/scripts/${workerName}/deployments`;

  async function request(path, token, body) {
    assert.ok(token, "Cloudflare renewal credential missing for this operation");
    const response = await send(account + path, { method: body ? "POST" : "GET", redirect: "manual",
      signal: AbortSignal.timeout(8_000), headers: { Authorization: `Bearer ${token}`,
        Accept: "application/json", ...(body && { "Content-Type": "application/json" }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Cloudflare renewal request returned HTTP ${response.status}`);
    }
    const data = await response.json();
    assert.ok(data.success === true, "Cloudflare renewal request failed");
    return data.result;
  }

  return {
    async readDeployment() {
      const result = await request(deployments + "?per_page=1", workerReadToken);
      const versions = result?.deployments?.[0]?.versions;
      if (versions?.length !== 1 || versions[0].percentage !== 100 || !uuid.test(versions[0].version_id ?? "")) return null;
      return versions[0].version_id;
    },
    async readDeploymentHistory() {
      const result = await request(deployments + "?per_page=3", workerReadToken);
      assert.ok(Array.isArray(result?.deployments), "Cloudflare deployment history is unavailable");
      return result.deployments.slice(0, 3).map(row => {
        const [version] = row.versions ?? [];
        assert.ok(uuid.test(row.id ?? "") && Number.isFinite(Date.parse(row.created_on)) &&
          row.versions?.length === 1 && version.percentage === 100 && uuid.test(version.version_id ?? ""),
        "Cloudflare deployment history has an ambiguous version");
        return { id: row.id, version: version.version_id, createdAt: Date.parse(row.created_on),
          operation: row.annotations?.["workers/message"] ?? null };
      });
    },
    async readLedger() {
      const settleRead = readBudget?.book(ledgerReadEnvelope);
      const result = await request(`/d1/database/${visibilityDatabaseId}/query`, ledgerReadToken, { sql: `
        SELECT state.epoch, state.active_generation AS generation, cert.manifest_sha256 AS manifestSha256,
          EXISTS(SELECT 1 FROM visibility_command WHERE source_revision IS NULL) +
          EXISTS(SELECT 1 FROM source_mutation_barrier WHERE outcome IS NULL) AS pending
        FROM visibility_epoch AS state LEFT JOIN visibility_certificate AS cert
          ON cert.generation = state.active_generation AND cert.epoch = state.epoch WHERE state.slot = 1` });
      const readback = result?.[0];
      assert.ok(result?.length === 1 && readback?.success === true && readback.meta?.rows_written === 0 &&
        readback.results?.length === 1, "No complete read-only visibility receipt");
      settleRead?.(readback.meta.rows_read);
      return { ...readback.results[0], checkedAt: now() };
    },
    async readVersion(version) {
      assert.ok(uuid.test(version ?? ""), "Invalid staged Worker version");
      const result = await request(`/workers/scripts/${workerName}/versions/${version}`, workerReadToken);
      assert.equal(result?.id, version, "Cloudflare returned a different Worker version");
      return result;
    },
    async readLatestVersion() {
      const result = await request(`/workers/scripts/${workerName}/versions?per_page=1`, workerReadToken);
      const id = result?.items?.[0]?.id;
      assert.match(id ?? "", uuid, "Latest Worker upload could not be verified");
      return id;
    },
    async promote(version, kind = "renewal") {
      assert.ok(uuid.test(version ?? ""), "Invalid Worker deployment target");
      await request(deployments, workerToken, { strategy: "percentage", versions: [{ version_id: version, percentage: 100 }],
        annotations: { "workers/message": kind === "rollback" ? "Restore the certified catalogue incumbent" :
          kind === "generation" ? "Promote the certified catalogue generation" :
          "Expiry-only renewal of the certified public catalogue" } });
    },
  };
}

export function verifyScopedRenewal(active, successor, observed, now = Date.now()) {
  assert.ok(digestFields.every(key => active[key] === successor[key] && sha.test(active[key] ?? "")) &&
    typeof active.routingVersion === "string" && active.routingVersion.length > 0 &&
    successor.routingVersion === active.routingVersion &&
    uuid.test(active.workerVersion) && uuid.test(successor.workerVersion) &&
    active.workerVersion !== successor.workerVersion &&
    Number.isSafeInteger(active.epoch) && active.epoch >= 0 && successor.epoch === active.epoch,
  "Successor changes the certified release");
  assert.ok(Number.isSafeInteger(now) && Number.isSafeInteger(active.expiresAt) &&
    Number.isSafeInteger(successor.expiresAt) && successor.expiresAt > active.expiresAt &&
    successor.expiresAt <= active.expiresAt + 7 * 24 * 60 * minute &&
    now >= active.expiresAt - recurringRenewalLeadMs && now < active.expiresAt - 15 * minute,
  "Outside the scoped renewal window or expiry budget");

  // The provider, source and ledger readers supply independent, current evidence.
  const { ledger, source, staged, ingress } = observed;
  assert.ok([ledger, source, staged, ingress].every(proof => Number.isSafeInteger(proof?.checkedAt) &&
    proof.checkedAt <= now && now - proof.checkedAt <= 5 * minute), "Stale or missing renewal evidence");
  assert.ok(ledger.epoch === active.epoch && ledger.pending === 0 &&
    ledger.generation === active.generation && ledger.manifestSha256 === active.generation,
  "The visibility certificate or pending withdrawals changed");
  assert.ok(source.generation === active.generation && source.projectionSha256 === active.projectionSha256 &&
    source.controlsSha256 === active.sourceControlsSha256 && source.restrictionsActive === true,
  "The authoritative projection or alternate-path protections changed");
  assert.ok(staged.workerVersion === successor.workerVersion && staged.expiresAt === successor.expiresAt &&
    staged.generation === successor.generation && staged.assetSha256 === successor.assetSha256 &&
    staged.sitemapSha256 === successor.sitemapSha256 && staged.workerFirst === true,
  "Staged Worker or sitemap differs from the successor");
  assert.ok(ingress.routingVersion === active.routingVersion && ingress.canonicalReadsPassed === true &&
    ingress.withdrawalPathsPassed === true, "Current production routing or withdrawal checks failed");
}

/** Hosts must hold one durable claim for this exact transition. A claimed
 * attempt can be reconciled by live readback without resubmitting a deployment. */
export async function renewScopedPublication({ active, successor, readEvidence, readDeployment,
  claim, promote, verifyProduction, now = Date.now }) {
  const evidence = await readEvidence();
  verifyScopedRenewal(active, successor, evidence, now());
  const deployed = await readDeployment();
  if (deployed !== successor.workerVersion) {
    assert.equal(deployed, active.workerVersion, "An unexpected or split Worker deployment is live");
    const transition = { from: active.workerVersion, to: successor.workerVersion, generation: active.generation };
    assert.equal(await claim(transition), true, "The scoped renewal was already claimed; reconcile its deployment");
    assert.equal(await readDeployment(), active.workerVersion, "Worker deployment changed after the renewal claim");
    const refreshed = await readEvidence();
    verifyScopedRenewal(active, successor, refreshed, now());
    try {
      await promote(successor.workerVersion);
    } catch {
      assert.equal(await readDeployment(), successor.workerVersion, "Renewal outcome is unconfirmed; reconcile without replay");
    }
  }
  assert.equal(await readDeployment(), successor.workerVersion, "Successor is not the sole deployed Worker version");
  assert.equal(await verifyProduction(successor), true, "Renewal failed production verification");
  return { generation: successor.generation, workerVersion: successor.workerVersion, expiresAt: successor.expiresAt };
}
