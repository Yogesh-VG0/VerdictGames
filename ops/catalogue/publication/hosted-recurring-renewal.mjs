import {validRoutingVersion} from './cloudflare-routing.mjs';
import assert from "node:assert/strict";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { recurringRenewalLeadMs } from "./renew-scoped-publication.mjs";

const minute = 60_000;
const week = 7 * 24 * 60 * minute;
const scriptName = "scoped-expiry-worker.js";
const maximumBundle = 6 * 1024 * 1024;
const expiryMarker = /expiresAt:(\d+(?:e\d+)?),documents:/g;
const sha256 = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function requiresPairedRenewal(candidate) {
  return Boolean(candidate.servingRollback || candidate.scopedWithdrawalRecovery);
}

export function nextRenewalWindow(candidate, now = Date.now()) {
  // A previously sealed freeze only establishes source continuity while that
  // exact set of controls remains in effect. Dirty data needs a new source seal.
  if (requiresPairedRenewal(candidate) || candidate.source.kind !== "frozen-projection") return null;
  const { expiresAt, projectionSha256, sourceControlsSha256 } = candidate.successor;
  // Give a missed hourly dispatch another opportunity on the existing schedule.
  // Source, routing, quota and visibility evidence must still be fresh at both.
  const from = expiresAt - recurringRenewalLeadMs;
  const until = expiresAt - 15 * minute;
  if (now < from || now >= until) return null;
  assert.ok(candidate.source.complete === true && candidate.source.projectionSha256 === projectionSha256 &&
    candidate.source.controlsSha256 === sourceControlsSha256, "Renewal cannot carry forward a different source seal");
  return { from, until, expiresAt: expiresAt + week };
}

export function renewalOnlyAction(candidate, id, receipt, now = Date.now()) {
  if (requiresPairedRenewal(candidate)) return null;
  // Expired authority can never activate. A durable acceptance of that
  // exact renewal can separately support the NEXT certificate's preparation.
  if (candidate.kind === 'renewal' && now < candidate.until) return now >= candidate.from ? 'activate' : null;
  return receipt && receipt.target === candidate.successor.workerVersion && receipt.candidate_sha256 === id &&
    receipt.accepted_utc && nextRenewalWindow(candidate, now) ? 'prepare' : null;
}

export async function renewalFallbackAction(candidate, id, control, now = Date.now()) {
  if (requiresPairedRenewal(candidate)) return null;
  if (candidate.kind === 'renewal') {
    if (now < candidate.until) return renewalOnlyAction(candidate, id, null, now);
    if (!nextRenewalWindow(candidate, now)) return null;
  }
  const receipt = await control.prepare(`SELECT target,candidate_sha256,accepted_utc
    FROM hosted_publication_transition WHERE predecessor=?`, 8).bind(candidate.active.workerVersion).first();
  return renewalOnlyAction(candidate, id, receipt, now);
}

export function extendScopedWorkerExpiry(source, previous, expiresAt) {
  const [marker, ...extra] = source.matchAll(expiryMarker);
  assert.ok(marker && extra.length === 0 && Number(marker[1]) === previous && expiresAt > previous,
    "Worker bundle does not have the single reviewed expiry marker");
  const index = marker.index + "expiresAt:".length;
  return source.slice(0, index) + String(expiresAt) + source.slice(index + marker[1].length);
}

export async function readBoundedMultipart(response) {
  const contentType = response.headers.get("content-type");
  assert.ok(response.body && /^multipart\/form-data;\s*boundary=/i.test(contentType ?? ""),
    "Worker bundle endpoint did not return multipart content");
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      assert.ok(bytes <= maximumBundle, "Worker bundle exceeds the renewal transfer limit");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return new Response(new Blob(chunks), { headers: { "Content-Type": contentType } }).formData();
}

export function createRenewalStager({ accountId, workerName, readToken, writeToken, cloud, send = fetch }) {
  assert.ok(/^[a-f0-9]{32}$/.test(accountId) && workerName === "verdictgames-offline-scoped-preview" &&
    readToken && writeToken, "Exact renewal Worker and scoped credentials required");
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${workerName}`;

  async function request(path, body) {
    const response = await send(url + path, { method: body ? "POST" : "GET", redirect: "manual",
      signal: AbortSignal.timeout(10_000), headers: { Authorization: `Bearer ${body ? writeToken : readToken}` }, body });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Worker version preparation returned HTTP ${response.status}`);
    }
    return response;
  }

  async function readLatest() {
    const payload = await (await request("/versions")).json();
    assert.ok(payload.success === true && uuid.test(payload.result?.items?.[0]?.id ?? ""),
      "Latest uploaded Worker could not be verified");
    return payload.result.items[0].id;
  }

  async function currentVersion(active) {
    const [deployed, latest, metadata] = await Promise.all([
      cloud.readDeployment(), readLatest(), cloud.readVersion(active.workerVersion),
    ]);
    assert.ok(deployed === active.workerVersion && latest === deployed &&
      sha256.test(active.workerContentEtag) && metadata.resources?.script?.etag === active.workerContentEtag,
    "The accepted Worker is no longer both deployed and the latest upload");
    return metadata;
  }

  return async function stage(active, expiresAt) {
    const metadata = await currentVersion(active);
    const runtime = metadata.resources.script_runtime;
    assert.ok(Number.isSafeInteger(metadata.number) && runtime?.assets?.raw_run_worker_first === true &&
      runtime.assets.serve_directly === false && runtime.assets.html_handling === "none" &&
      runtime.assets.base_path === "/" && runtime.usage_model === "standard" &&
      /^\d{4}-\d{2}-\d{2}$/.test(runtime.compatibility_date ?? ""),
    "The incumbent does not have the reviewed Worker-first asset runtime");
    const bindings = metadata.resources.bindings.map(binding => {
      // keep_assets retains the manifest. The runtime binding still has to be
      // present in the new version's metadata.
      if (binding.type === "assets" && binding.name === "ASSETS") return { type: "assets", name: "ASSETS" };
      if (binding.type === "plain_text") return { ...binding,
        text: binding.name === "PUBLICATION_EXPIRES_AT" ? String(expiresAt) : binding.text };
      if (binding.name === "VISIBILITY" && binding.type === "d1") return binding;
      assert.ok(binding.name === "SCOPED_SITEMAP_PUBLIC_API_KEY" && binding.type === "secret_text",
        "Unexpected Worker binding requires separate deployment review");
      return { name: binding.name, type: "inherit" };
    });
    assert.ok(bindings.some(binding => binding.name === "ASSETS") &&
      bindings.some(binding => binding.name === "PUBLICATION_EXPIRES_AT") &&
      bindings.some(binding => binding.name === "SCOPED_SITEMAP_PUBLIC_API_KEY"), "Published Worker bindings are incomplete");

    const source = await readBoundedMultipart(await request("/content/v2"));
    const parts = [...source.entries()];
    assert.ok(source.has(scriptName) && parts.length <= 2 && new Set(parts.map(([name]) => name)).size === parts.length &&
      parts.every(([name, file]) => (name === scriptName || name === scriptName + ".map") &&
        file instanceof Blob && file.name === name), "Unexpected modules in the accepted Worker");
    const updated = new FormData();
    updated.set("metadata", JSON.stringify({ main_module: scriptName, bindings,
      compatibility_date: runtime.compatibility_date, compatibility_flags: runtime.compatibility_flags ?? [],
      usage_model: runtime.usage_model, keep_assets: true,
      assets: { config: { html_handling: "none", run_worker_first: true } },
      annotations: { "workers/message": "Prepare a recurring expiry-only renewal of the accepted catalogue" },
    }));
    updated.set(scriptName, new Blob([extendScopedWorkerExpiry(await source.get(scriptName).text(),
      active.expiresAt, expiresAt)], { type: "application/javascript+module" }), scriptName);
    if (source.has(scriptName + ".map")) updated.set(scriptName + ".map", source.get(scriptName + ".map"), scriptName + ".map");
    // The provider's keep_assets uses the previous upload. If another upload
    // intervenes, never queue this successor for production.
    await currentVersion(active);
    const payload = await (await request("/versions?bindings_inherit=strict", updated)).json();
    const id = payload.result?.id;
    assert.ok(payload.success === true && uuid.test(id ?? ""), "New renewal version was not recorded");
    const next = await cloud.readVersion(id);
    assert.ok(next.number === metadata.number + 1 && await readLatest() === id &&
      await cloud.readDeployment() === active.workerVersion && sha256.test(next.resources?.script?.etag ?? "") &&
      next.resources.bindings?.some(binding => binding.name === "ASSETS" && binding.type === "assets"),
    "Renewal upload did not directly follow the accepted version");
    return { ...active, workerVersion: id, workerContentEtag: next.resources.script.etag, expiresAt };
  };
}

export async function prepareRecurringRenewal({ candidate, id, envelope, control, hold, verifyActive,
  stage, enqueue, clock = Date.now }) {
  const timing = nextRenewalWindow(candidate, clock());
  if (!timing) return null;
  const active = candidate.successor;
  const accepted = await control.prepare(`SELECT target, candidate_sha256, accepted_utc FROM hosted_publication_transition
    WHERE predecessor=?`).bind(candidate.active.workerVersion).first();
  assert.ok(accepted?.target === active.workerVersion && accepted.candidate_sha256 === id && accepted.accepted_utc,
    "Recurring renewal requires the prior durable acceptance");
  const proof = { kind: "renewal", source: candidate.source, active, successor: active,
    from: timing.from, until: timing.until, denied: candidate.denied, canaries: candidate.canaries };
  const routingVersion = await verifyActive(proof);
  assert.ok(validRoutingVersion(routingVersion) &&
    routingVersion.startsWith('cf_') === Boolean(active.routingVersion?.startsWith('cf_')),
  "Renewal requires a verified live Vercel release or matching Cloudflare routing authority");
  const currentRelease = { ...active, routingVersion };
  const batchSha256 = migrationDigest({ purpose: "prepare-recurring-renewal", predecessor: active.workerVersion });
  const permit = await hold({ batchSha256, writes: 1 });
  assert.ok(permit?.batchSha256 === batchSha256 && permit.rows === 1 &&
    clock() < Math.min(timing.until, permit.deadline), "Recurring renewal is already claimed or outside its budget");
  const successor = await stage(currentRelease, timing.expiresAt);
  return enqueue({ ...proof, active: currentRelease, successor }, envelope.signature);
}
