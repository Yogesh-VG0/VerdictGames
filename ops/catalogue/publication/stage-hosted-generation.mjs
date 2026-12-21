import { setTimeout as pause } from 'node:timers/promises';
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { verifyStagedWorker } from "./hosted-publication-adapters.mjs";
import { validPublicationAssetPath } from "./plan-catalogue-generation.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";

const maxFileBytes = 25 * 1024 * 1024;
const maxReplyBytes = 2 * 1024 * 1024;
const sha = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const tokenShape = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){2}$/;
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const mime = { ".html": "text/html; charset=utf-8", ".xml": "application/xml; charset=utf-8",
  ".js": "application/javascript", ".json": "application/json", ".css": "text/css", ".txt": "text/plain; charset=utf-8",
  ".woff": "font/woff", ".woff2": "font/woff2", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon" };

function readCheckedFile(root, name, digest) {
  assert.ok(validPublicationAssetPath(name) && sha.test(digest), "Invalid publication asset path or digest");
  const file = resolve(root, name);
  const real = realpathSync(file);
  const within = relative(root, real);
  assert.ok(real === file && within && !within.startsWith("..") && !isAbsolute(within), "Publication asset escapes its inspected directory");
  const metadata = statSync(file);
  assert.ok(metadata.isFile() && metadata.size <= maxFileBytes, "Publication asset exceeds the Free file-size limit");
  const bytes = readFileSync(file);
  assert.ok(bytes.length === metadata.size && sha256(bytes) === digest, "Publication asset bytes changed after inspection");
  return bytes;
}

export function createPublicationUploadManifest(directory, hashes, assetHash) {
  const root = realpathSync(directory);
  const paths = Object.keys(hashes).sort();
  assert.ok(paths.length > 0 && paths.length <= 20_000, "Worker asset inventory is outside the Free limit");
  const manifest = Object.create(null);
  const byHash = new Map();
  for (const name of paths) {
    const bytes = readCheckedFile(root, name, hashes[name]);
    const extension = extname(name);
    const hash = assetHash ? assetHash(bytes, extension.slice(1)) : createHash("sha256")
      .update(bytes.toString("base64")).update(extension.slice(1)).digest("hex").slice(0, 32);
    assert.match(hash, /^[a-f0-9]{32}$/, "Invalid Cloudflare asset hash");
    const prior = byHash.get(hash);
    assert.ok(!prior || (hashes[prior.name] === hashes[name] && prior.extension === extension), "Conflicting Cloudflare asset hash");
    manifest["/" + name] = { hash, size: bytes.length };
    if (!prior) byHash.set(hash, { name, extension, size: bytes.length });
  }
  return { manifest, byHash, bytesFor: name => readCheckedFile(root, name, hashes[name]) };
}

async function providerResult(response, expected) {
  if (!expected.includes(response.status)) {
    await response.body?.cancel();
    throw new Error("Cloudflare asset staging returned HTTP " + response.status);
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    assert.ok(length <= maxReplyBytes, "Cloudflare asset reply exceeds its byte bound");
    chunks.push(chunk);
  }
  const json = JSON.parse(Buffer.concat(chunks));
  assert.ok(json.success === true, "Cloudflare asset staging was not confirmed");
  return json.result ?? {};
}

/** Uploads an immutable version, leaving deployment and source activation to the signed publisher. */
export async function stageHostedGeneration({ config, cloud, writeToken, wranglerSession, active, release, directory, hashes, bundle,
  bundleSha256, retainedPackage, expectedLatest = active.workerVersion, replacement, trustedLatest, stagedFrom, servingRollback = false,
  deadline, send = fetch, clock = Date.now, settle = pause, progress = () => {} }) {
  const { accountId, workerName } = config;
  // Wrangler OAuth sessions have a different wire format from scoped API
  // tokens. Never infer OAuth from punctuation or fall back between credentials.
  if (wranglerSession !== undefined) {
    assert.ok(writeToken === undefined && wranglerSession?.type === "oauth" &&
      typeof wranglerSession.token === "string" && wranglerSession.token.length <= 4096 &&
      /^[A-Za-z0-9_~-]+\.[A-Za-z0-9_~-]+$/.test(wranglerSession.token) &&
      wranglerSession.token.length >= 20, "Invalid Wrangler OAuth session");
    writeToken = wranglerSession.token;
  }
  const deployedVersion = stagedFrom?.workerVersion ?? active.workerVersion;
  assert.ok(/^[a-f0-9]{32}$/.test(accountId) && workerName === "verdictgames-offline-scoped-preview" &&
    (wranglerSession !== undefined || /^[A-Za-z0-9_-]{20,}$/.test(writeToken ?? "")) && uuid.test(active.workerVersion) && uuid.test(expectedLatest) &&
    release.generation !== active.generation && clock() < deadline &&
    !(stagedFrom && replacement) && (!servingRollback || !stagedFrom && !replacement &&
      ['assetSha256', 'sitemapSha256', 'projectionSha256', 'routingVersion', 'epoch'].every(field => release[field] === active[field])) &&
    (stagedFrom ? uuid.test(deployedVersion) && deployedVersion !== active.workerVersion &&
      expectedLatest === active.workerVersion && ['assetSha256', 'sitemapSha256', 'projectionSha256',
        'sourceControlsSha256', 'routingVersion', 'epoch'].every(field => release[field] === active[field])
      : replacement || servingRollback || release.assetSha256 !== active.assetSha256) &&
    release.expiresAt > deadline && Buffer.isBuffer(bundle) && bundle.length <= 6 * 1024 * 1024 &&
    sha256(bundle) === bundleSha256, "Invalid changed-generation staging request");
  assert.equal(migrationDigest(hashes), release.assetSha256, "Asset inventory differs from the staged release");
  if (stagedFrom) await verifyStagedWorker(cloud, active, config, clock);
  const incumbent = await cloud.readVersion(active.workerVersion);
  const runtime = incumbent.resources.script_runtime;
  async function deploymentMatches() {
    if (!replacement) return await cloud.readDeployment() === deployedVersion;
    const [live] = await cloud.readDeploymentHistory();
    return live?.id === replacement.deployment.id && live.version === replacement.deployment.version;
  }
  assert.ok(await deploymentMatches() && runtime?.assets?.raw_run_worker_first === true &&
    runtime.assets.serve_directly === false && runtime.assets.html_handling === "none" && runtime.assets.base_path === "/" &&
    runtime.usage_model === "standard", "The staging target is not the accepted Worker-first release");
  assert.equal(incumbent.resources.bindings.find(binding => binding.name === "VISIBILITY")?.id, config.visibilityDatabaseId);
  const checkUploadBase = async () => {
    const [deployed, uploaded] = await Promise.all([deploymentMatches(), cloud.readLatestVersion()]);
    assert.ok(deployed && uploaded === expectedLatest, "Cloudflare upload or deployment moved before staging");
  };
  if ((replacement || trustedLatest) && expectedLatest !== active.workerVersion) {
    assert.equal(trustedLatest?.workerVersion, expectedLatest, 'Reviewed latest upload lacks a pinned predecessor');
    await verifyStagedWorker(cloud, trustedLatest, config, clock);
  } else if (expectedLatest !== active.workerVersion) {
    const latest = await cloud.readVersion(expectedLatest);
    assert.ok(latest.resources.bindings.some(binding => binding.name === "PUBLICATION_ASSET_SHA256" &&
      binding.text === active.assetSha256) && latest.resources.bindings.some(binding => binding.name === "PUBLIC_CATALOGUE_GENERATION" &&
      binding.text === active.generation), "The reviewed latest upload does not carry the accepted catalogue");
  }
  const values = { PUBLIC_CATALOGUE_GENERATION: release.generation, PUBLICATION_ASSET_SHA256: release.assetSha256,
    PUBLICATION_SITEMAP_SHA256: release.sitemapSha256, PUBLICATION_EXPIRES_AT: String(release.expiresAt),
    PUBLICATION_WORKER_FIRST: "1" };
  const bindings = incumbent.resources.bindings.filter(binding => !Object.hasOwn(values, binding.name)).map(binding => {
    if (binding.type === "plain_text") return binding;
    if (binding.type === "assets" && binding.name === "ASSETS") return { type: "assets", name: "ASSETS" };
    if (binding.name === "VISIBILITY" && binding.type === "d1") return binding;
    assert.ok(binding.name === "SCOPED_SITEMAP_PUBLIC_API_KEY" && binding.type === "secret_text", "Unexpected production Worker binding");
    return { type: "inherit", name: binding.name };
  });
  for (const [name, text] of Object.entries(values)) bindings.push({ type: "plain_text", name, text });
  const { manifest, byHash, bytesFor } = retainedPackage ?? createPublicationUploadManifest(directory, hashes);
  const root = `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers`;
  const script = `${root}/scripts/${workerName}`;
  const post = (url, token, body, json = false) => {
    const remaining = deadline - clock();
    assert.ok(remaining > 0, "Changed-generation staging deadline expired");
    // A 50 MiB bucket expands to ~67 MiB on the wire. Only this immutable
    // transfer gets more time. Never extend the overall deadline or retry.
    const timeout = url === root + "/assets/upload?base64=true" ? 90_000 : 20_000;
    return send(url, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(Math.min(remaining, timeout)),
      headers: { Authorization: `Bearer ${token}`, ...(json && { "Content-Type": "application/json" }) }, body });
  };
  await checkUploadBase();
  const session = await providerResult(await post(script + "/assets-upload-session", writeToken, JSON.stringify({ manifest }), true), [200, 201]);
  assert.ok(typeof session.jwt === "string" && tokenShape.test(session.jwt) && Array.isArray(session.buckets) &&
    session.buckets.every(bucket => Array.isArray(bucket) && bucket.length > 0), "Invalid Cloudflare assets session");
  const requested = session.buckets.flat();
  assert.ok(requested.length === new Set(requested).size && requested.every(hash => byHash.has(hash)), "Cloudflare requested unknown or duplicate assets");
  let completion = session.jwt;
  let transferredBytes = 0;
  for (const [index, bucket] of session.buckets.entries()) {
    assert.ok(bucket.reduce((total, hash) => total + byHash.get(hash).size, 0) <= 50 * 1024 * 1024,
      "Cloudflare asset bucket exceeds the bounded multipart transfer size");
    const form = new FormData();
    for (const hash of bucket) {
      const { name, extension, size } = byHash.get(hash);
      const bytes = bytesFor(name);
      assert.ok(bytes.length === size && sha256(bytes) === hashes[name], "Changed asset differs from its immutable digest");
      transferredBytes += size;
      form.append(hash, new Blob([bytes.toString("base64")], { type: mime[extension] ?? "application/octet-stream" }), hash);
    }
    const last = index === session.buckets.length - 1;
    const result = await providerResult(await post(root + "/assets/upload?base64=true", session.jwt, form), last ? [201] : [200, 202]);
    if (last) {
      assert.ok(typeof result.jwt === "string" && tokenShape.test(result.jwt), "Cloudflare did not complete the immutable asset upload");
      completion = result.jwt;
    }
  }
  await checkUploadBase();
  const form = new FormData();
  form.set("metadata", JSON.stringify({ main_module: "scoped-expiry-worker.js", bindings, usage_model: runtime.usage_model,
    compatibility_date: runtime.compatibility_date, compatibility_flags: runtime.compatibility_flags ?? [],
    assets: { jwt: completion, config: { html_handling: "none", run_worker_first: true } } }));
  form.set("scoped-expiry-worker.js", new Blob([bundle], { type: "application/javascript+module" }), "scoped-expiry-worker.js");
  const uploaded = await providerResult(await post(script + "/versions?bindings_inherit=strict", writeToken, form), [200, 201]);
  assert.ok(uuid.test(uploaded.id) && uploaded.id !== active.workerVersion && uploaded.id !== deployedVersion,
    "Provider did not return a new Worker version");
  // The version POST is non-repeatable. Give the read replicas time to
  // converge. Only a missing new id or the exact old latest id can settle.
  const readAfterUpload = async read => {
    for (const delay of [750, 1500, 3000]) {
      assert.ok(clock() + delay < deadline, 'No staging time left for readback');
      await settle(delay);
      assert.ok(clock() < deadline && await deploymentMatches(), 'Deployment changed during readback');
      try { return await read(); }
      catch (error) {
        if (error.message !== 'Cloudflare renewal request returned HTTP 404' || delay === 3000) throw error;
      }
    }
  };
  progress('immutable version');
  const exact = await readAfterUpload(() => cloud.readVersion(uploaded.id));
  const successor = { ...release, workerVersion: uploaded.id, workerContentEtag: exact.resources?.script?.etag };
  assert.match(successor.workerContentEtag ?? "", sha);
  progress('immutable bindings');
  await verifyStagedWorker(cloud, successor, config, clock);
  progress('latest version');
  let observed = await cloud.readLatestVersion();
  for (const delay of [1000, 2000, 4000]) {
    if (observed !== expectedLatest) break;
    assert.ok(clock() + delay < deadline && await deploymentMatches(), 'Staging fence changed');
    await settle(delay);
    observed = await cloud.readLatestVersion();
  }
  assert.ok(clock() < deadline && await deploymentMatches() && observed === uploaded.id,
    "Cloudflare upload or deployment moved while verifying the staged version");
  return { successor, files: Object.keys(manifest).length, uploaded: requested.length, transferredBytes };
}
