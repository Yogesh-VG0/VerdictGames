import {validRoutingVersion} from './cloudflare-routing.mjs';
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { validPublicationAssetPath } from "./plan-catalogue-generation.mjs";
import { planProviderStaticGeneration, providerStaticCandidate, updateStaticIgdbRating,
  verifyProviderStaticReceipt } from "./provider-static-generation.mjs";
import { readBoundedMultipart } from "./hosted-recurring-renewal.mjs";
import { stageHostedGeneration } from "./stage-hosted-generation.mjs";
import { publicationSignature } from "./hosted-publication.mjs";
import { bindMetadataAssets, findProviderMetadata, makeMetadataCandidate, metadataEntries, prepareMetadataAssets,
  renderProviderMetadata, revalidateMetadataCanaries, verifyMetadataReceipt } from "./provider-metadata-generation.mjs";

const sha = /^[a-f0-9]{64}$/;
const slug = /^[a-z0-9-]{1,100}$/;
const chunkSize = 120_000;
const maxChunks = 16;
const hour = 3_600_000;
const stageWindow = 3 * hour;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
export const hostedStaticAssetSchema = `CREATE TABLE IF NOT EXISTS hosted_static_asset_checkpoint (
  asset_sha256 TEXT NOT NULL, ordinal INTEGER NOT NULL, parts INTEGER NOT NULL,
  payload_sha256 TEXT NOT NULL, encoded TEXT NOT NULL,
  PRIMARY KEY(asset_sha256,ordinal)
) WITHOUT ROWID`;

function inspectCheckpoint(checkpoint, assetSha256) {
  const { hashes, manifest } = checkpoint;
  const names = Object.keys(hashes);
  assert.ok(sha.test(assetSha256) && names.length > 0 && names.length <= 20_000 &&
    Object.keys(manifest).length === names.length && migrationDigest(hashes) === assetSha256,
  "Static checkpoint does not match the accepted asset digest");
  for (const name of names) {
    const item = manifest["/" + name];
    assert.ok(validPublicationAssetPath(name) && sha.test(hashes[name]) && /^[a-f0-9]{32}$/.test(item?.hash ?? "") &&
      Number.isSafeInteger(item.size) && item.size >= 0 && item.size <= 25 * 1024 * 1024,
    "Static checkpoint contains an invalid file");
  }
  const { draft } = checkpoint;
  if (draft) {
    assert.ok(sha.test(draft.generation) && sha.test(draft.bundleSha256) && sha.test(draft.oldAssets) &&
      /^[a-f0-9-]{36}$/.test(draft.predecessor) && validRoutingVersion(draft.routingVersion) &&
      Number.isSafeInteger(draft.from) && draft.until === draft.from + stageWindow && draft.refresh,
    "Static checkpoint contains an invalid recovery draft");
  }
  return checkpoint;
}

export function packStaticCheckpoint(checkpoint, assetSha256, key) {
  inspectCheckpoint(checkpoint, assetSha256);
  const payload = gzipSync(JSON.stringify(checkpoint)).toString("base64");
  const parts = Math.ceil(payload.length / chunkSize);
  assert.ok(parts > 0 && parts <= maxChunks, "Static checkpoint exceeds its transfer bound");
  const digest = hash(payload);
  const signature = key ? publicationSignature("static-checkpoint:" + assetSha256 + ":" + digest, key) : digest;
  return Array.from({ length: parts }, (_, ordinal) => [assetSha256, ordinal, parts, signature,
    payload.slice(ordinal * chunkSize, (ordinal + 1) * chunkSize)]);
}

async function readCheckpoint(db, assetSha256, key, bootstrapDigest) {
  assert.match(assetSha256, sha);
  const { results } = await db.prepare(`SELECT ordinal,parts,payload_sha256,encoded FROM hosted_static_asset_checkpoint
    WHERE asset_sha256=? ORDER BY ordinal LIMIT 17`, maxChunks + 4).bind(assetSha256).all();
  if (!results.length) return null;
  const { parts, payload_sha256: digest } = results[0];
  assert.ok(parts === results.length && parts <= maxChunks && sha.test(digest) &&
    results.every((row, index) => row.ordinal === index && row.parts === parts && row.payload_sha256 === digest &&
      typeof row.encoded === "string" && row.encoded.length <= chunkSize && /^[A-Za-z0-9+/=]+$/.test(row.encoded)),
  "Static checkpoint is incomplete");
  const payload = results.map(row => row.encoded).join("");
  const payloadDigest = hash(payload);
  const signature = publicationSignature("static-checkpoint:" + assetSha256 + ":" + payloadDigest, key);
  assert.ok(digest === signature || digest === bootstrapDigest && payloadDigest === bootstrapDigest,
    "Static checkpoint signature changed");
  const unpacked = gunzipSync(Buffer.from(payload, "base64"), { maxOutputLength: 5 * 1024 * 1024 });
  return { checkpoint: inspectCheckpoint(JSON.parse(unpacked.toString("utf8")), assetSha256), parts, signature,
    accepted: digest === signature };
}

export async function readHostedStaticCheckpoint(db, assetSha256, key) {
  return (await readCheckpoint(db, assetSha256, key))?.checkpoint ?? null;
}

export async function verifyStaticCheckpointIntake(db, assetSha256, key, bootstrapDigest) {
  assert.match(bootstrapDigest ?? "", sha, "The accepted inventory upload needs the exact transfer digest");
  const proof = await readCheckpoint(db, assetSha256, key, bootstrapDigest);
  assert.ok(proof, "The accepted inventory upload is missing");
  return proof;
}

export async function acceptStaticCheckpoint(db, assetSha256, key, bootstrapDigest, hold, clock = Date.now) {
  const proof = await verifyStaticCheckpointIntake(db, assetSha256, key, bootstrapDigest);
  if (!proof.accepted) {
    const batchSha256 = migrationDigest({ purpose: "accept-static-checkpoint", assetSha256, bootstrapDigest });
    const budget = await hold({ batchSha256, writes: proof.parts });
    assert.ok(budget?.batchSha256 === batchSha256 && budget.rows === proof.parts && clock() < budget.deadline,
      "Static checkpoint acceptance write budget unavailable");
    const result = await db.prepare(`UPDATE hosted_static_asset_checkpoint SET payload_sha256=?
      WHERE asset_sha256=? AND payload_sha256=?
      AND ordinal>=0 AND ordinal<?`, maxChunks + 4).bind(proof.signature, assetSha256, bootstrapDigest, proof.parts).all();
    assert.equal(result.meta.rows_written, proof.parts, "Checkpoint acceptance did not write its complete inventory");
  }
  assert.ok(await readHostedStaticCheckpoint(db, assetSha256, key), "Accepted static checkpoint did not verify");
  return { outcome: "static-provider-checkpoint-accepted", assets: Object.keys(proof.checkpoint.hashes).length };
}

export async function retainHostedStaticCheckpoint(db, checkpoint, assetSha256, activeAssetSha256, key, hold, clock) {
  if (await readHostedStaticCheckpoint(db, assetSha256, key)) return;
  const chunks = packStaticCheckpoint(checkpoint, assetSha256, key);
  const writes = chunks.length;
  const batchSha256 = migrationDigest({ purpose: "static-hosted-checkpoint", assetSha256 });
  const budget = await hold({ batchSha256, writes });
  assert.ok(budget?.batchSha256 === batchSha256 && budget.rows === writes && clock() < budget.deadline,
    "Static checkpoint write budget unavailable");
  const result = await db.batch(chunks.map(row => db.prepare(`INSERT INTO hosted_static_asset_checkpoint
    (asset_sha256,ordinal,parts,payload_sha256,encoded) VALUES (?,?,?,?,?)`).bind(...row)));
  assert.ok(result.reduce((sum, row) => sum + row.meta.rows_written, 0) <= writes &&
    await readHostedStaticCheckpoint(db, assetSha256, key), "Static checkpoint write did not verify");
  // The preceding asset checkpoint remains usable until publication accepts this successor.
  assert.ok(await readHostedStaticCheckpoint(db, activeAssetSha256, key), "Predecessor static checkpoint disappeared");
}

async function pruneStaticCheckpoints(db, current, nextAssetSha256, hold) {
  const { results } = await db.prepare(`SELECT asset_sha256,COUNT(*) AS parts FROM hosted_static_asset_checkpoint
    WHERE asset_sha256 NOT IN (?,?,?) GROUP BY asset_sha256 LIMIT 4`)
    .bind(current.active.assetSha256, current.successor.assetSha256, nextAssetSha256).all();
  if (!results.length) return;
  const writes = results.reduce((sum, row) => sum + row.parts, 0);
  assert.ok(results.every(row => sha.test(row.asset_sha256) && row.parts >= 1 && row.parts <= maxChunks),
    "Obsolete static checkpoint inventory is invalid");
  const batchSha256 = migrationDigest({ purpose: "prune-static-checkpoints", assets: results.map(row => row.asset_sha256).sort() });
  const budget = await hold({ batchSha256, writes });
  if (!budget || Date.now() >= budget.deadline) return;
  const removed = await db.batch(results.map(({ asset_sha256: digest }) =>
    db.prepare("DELETE FROM hosted_static_asset_checkpoint WHERE asset_sha256=?").bind(digest)));
  assert.ok(removed.reduce((sum, row) => sum + row.meta.rows_written, 0) <= writes,
    "Static checkpoint retention exceeded its write budget");
}

async function recentRatingChanges(db, generation, now) {
  const { results } = await db.prepare(`SELECT g.id AS gameId,g.slug,e.provider_id AS providerId,
    g.detail->>'igdb_rating' AS before,e.fields->>'igdb_rating' AS after,e.observed_at AS observedAt,
    s.slot,s.evidence_sha256 AS evidenceSha256
    FROM catalogue_provider_slot s JOIN catalogue_provider_evidence e
      ON CAST(e.observed_at/3600000 AS INTEGER)=s.slot AND e.provider='igdb'
    JOIN game g ON g.id=e.game_id AND g.detail->>'igdb_id'=e.provider_id
    WHERE s.slot>=? AND s.certificate=? AND e.observed_at<=?
      AND g.detail->>'score_source'='steam' AND g.detail->>'rawg_metacritic' IS NULL
      AND g.detail->>'igdb_rating'=g.detail->>'critic_score'
      AND g.detail->>'igdb_rating' BETWEEN 1 AND 100 AND e.fields->>'igdb_rating' BETWEEN 1 AND 100
      AND g.detail->>'igdb_rating'<>e.fields->>'igdb_rating'
    ORDER BY e.observed_at DESC,g.id LIMIT 8`).bind(Math.floor(now / hour) - 24, generation, now).all();
  return results;
}

async function readDocument(path, active, wanted, send) {
  const res = await send("https://www.verdict.games/" + path.slice(0, -5), { redirect: "manual", cache: "no-store",
    signal: AbortSignal.timeout(6500) });
  if (res.status !== 200 || res.headers.get("x-verdict-generation") !== active.generation || !res.body ||
      !res.headers.get("content-type")?.startsWith("text/html") || !res.headers.get("cache-control")?.includes("no-store")) {
    await res.body?.cancel();
    return null;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.byteLength;
    assert.ok(size <= 2 * 1024 * 1024, "Incumbent static game document exceeds its bound");
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  return hash(bytes) === wanted ? bytes.toString("utf8") : null;
}

async function renderProviderChange(db, checkpoint, active, state, now, send) {
  for (const refresh of await recentRatingChanges(db, active.generation, now)) {
    if (!slug.test(refresh.slug) || state.denied.includes(refresh.gameId)) continue;
    const path = `game/${refresh.slug}.html`;
    const frozen = checkpoint.hashes[path];
    if (!frozen) continue;
    const page = await readDocument(path, active, frozen, send);
    if (!page) continue;
    let bytes;
    try { bytes = Buffer.from(updateStaticIgdbRating(page, refresh)); }
    catch (error) {
      if (error?.code !== "ERR_ASSERTION") throw error;
      continue; // An unfamiliar template or presentation boundary must keep its accepted bytes.
    }
    const asset = { hash: hash(bytes.toString("base64") + "html").slice(0, 32), size: bytes.length };
    const updated = { hashes: { ...checkpoint.hashes, [path]: hash(bytes) },
      manifest: { ...checkpoint.manifest, ["/" + path]: asset } };
    return { path, refresh, bytes, asset, updated };
  }
  return null;
}

async function readActiveModule({ config, cloud, readToken, active, send }) {
  const check = async () => {
    const [live, last, version] = await Promise.all([
      cloud.readDeployment(), cloud.readLatestVersion(), cloud.readVersion(active.workerVersion),
    ]);
    assert.ok(live === active.workerVersion && last === live && version.resources?.script?.etag === active.workerContentEtag,
      "Automatic static update does not have its exact accepted Worker");
  };
  await check();
  const res = await send(`https://api.cloudflare.com/client/v4/accounts/${config.accountId}/workers/scripts/${config.workerName}/content/v2`,
    { redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { Authorization: "Bearer " + readToken } });
  assert.ok(res.ok, "Accepted Worker module is unavailable");
  const parts = await readBoundedMultipart(res);
  const name = "scoped-expiry-worker.js";
  assert.ok([...parts.keys()].every(key => key === name || key === name + ".map") && parts.get(name) instanceof Blob,
    "Automatic static update requires the reviewed Worker module");
  const script = await parts.get(name).text();
  await check();
  return script;
}

async function rebindBundle({ generation, ...read }) {
  const pieces = (await readActiveModule(read)).split(read.active.generation);
  // Each reviewed binding literal describes the same generation. Reject any
  // different bundle layout rather than treating a partial edit as a release.
  assert.equal(pieces.length, 5, "Worker generation literals are not the reviewed layout");
  return Buffer.from(pieces.join(generation));
}

export async function readUploadedModule(config, version, readToken, send) {
  const root = `https://api.cloudflare.com/client/v4/accounts/${config.accountId}/workers/workers`;
  const res = await send(`${root}/${config.workerName}/versions/${version}?include=modules`,
    { redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { Authorization: "Bearer " + readToken } });
  assert.ok(res.ok && res.body, "The immutable uploaded Worker module is unavailable");
  const parts = [];
  let length = 0;
  for await (const chunk of res.body) {
    length += chunk.byteLength;
    assert.ok(length <= 9 * 1024 * 1024, "Uploaded Worker readback exceeds its bound");
    parts.push(chunk);
  }
  const { success, result } = JSON.parse(Buffer.concat(parts).toString("utf8"));
  const content = result?.modules?.[0];
  assert.ok(success === true && result.id === version && result.main_module === "scoped-expiry-worker.js" &&
    result.modules?.length === 1 && content.name === result.main_module &&
    content.content_type === "application/javascript+module" && typeof content.content_base64 === "string" &&
    /^[A-Za-z0-9+/=]+$/.test(content.content_base64), "Unexpected code in the immutable upload readback");
  return Buffer.from(content.content_base64, "base64");
}

async function recoverHostedStaticProvider({ active, activeCheckpoint, current, catalogue, state, latest, control,
  cloud, config, readToken, key, verifyActive, source, send, clock }) {
  const uploaded = await cloud.readVersion(latest);
  const binding = name => uploaded.resources?.bindings?.find(row => row.name === name && row.type === "plain_text")?.text;
  const asset = binding("PUBLICATION_ASSET_SHA256");
  if (!sha.test(asset ?? "") || asset === active.assetSha256) return null;
  const checkpoint = await readHostedStaticCheckpoint(control, asset, key);
  const draft = checkpoint?.draft;
  if (!draft || draft.predecessor !== active.workerVersion || draft.oldAssets !== active.assetSha256 ||
      draft.generation !== binding("PUBLIC_CATALOGUE_GENERATION") || clock() < draft.from) return null;
  if (draft.refresh.kind === 'discovery') return null;
  if (['rawg-metadata', 'steam-reviews', 'steam-metadata-pair', 'reviewed-presentation'].includes(draft.refresh.kind)) {
    if (!source) return null;
    const stagedBase = { ...active, routingVersion: draft.routingVersion };
    const prepared = bindMetadataAssets({ active: stagedBase, baseline: activeCheckpoint.hashes, hashes: checkpoint.hashes,
      refresh: draft.refresh, state });
    if (prepared.plan.generation !== draft.generation) return null;
    const actual = await readUploadedModule(config, latest, readToken, send);
    assert.equal(hash(actual), draft.bundleSha256, 'The inactive metadata Worker differs from its signed draft');
    const stagedCandidate = makeMetadataCandidate({ ...prepared, current, from: draft.from, until: draft.until,
      staged: { workerVersion: latest, workerContentEtag: uploaded.resources?.script?.etag } });
    const candidate = revalidateMetadataCanaries(stagedCandidate, null, activeCheckpoint.hashes, checkpoint.hashes,
      active.routingVersion);
    if (clock() >= draft.until) {
      candidate.from = clock();
      candidate.until = Math.min(candidate.from + 30 * 60_000, active.expiresAt - 15 * 60_000);
      if (candidate.until - candidate.from < 5 * 60_000) return null;
    }
    await verifyMetadataReceipt(catalogue, source, candidate, clock);
    await verifyActive(active);
    const [deployed, uploadedVersion] = await Promise.all([cloud.readDeployment(), cloud.readLatestVersion()]);
    assert.ok(deployed === active.workerVersion && uploadedVersion === latest, 'Worker versions changed during metadata recovery');
    return { candidate, files: Object.keys(checkpoint.hashes).length, transferred: 0, recovered: true };
  }
  if (draft.routingVersion !== active.routingVersion || clock() >= draft.until) return null;
  const plan = planProviderStaticGeneration({ active, refresh: draft.refresh, baseline: activeCheckpoint.hashes,
    hashes: checkpoint.hashes, state, expiresAt: active.expiresAt, now: clock() });
  assert.equal(plan.generation, draft.generation, "The recovered static generation differs from the signed draft");
  const actual = await readUploadedModule(config, latest, readToken, send);
  assert.equal(hash(actual), draft.bundleSha256, "The inactive Worker code differs from the signed draft");
  const candidate = providerStaticCandidate({ plan, from: draft.from, until: draft.until,
    staged: { workerVersion: latest, workerContentEtag: uploaded.resources?.script?.etag } }, { ...current, active }, clock());
  await verifyProviderStaticReceipt(catalogue, candidate, clock());
  await verifyActive(active);
  assert.equal(await cloud.readLatestVersion(), latest, "Another Worker version arrived during static upload recovery");
  return { candidate, files: Object.keys(checkpoint.hashes).length, transferred: 0, recovered: true };
}

export async function prepareHostedStaticProvider({ current, id, control, catalogue, ledger, hold, cloud, config,
  readToken, writeToken, key, routingVersion, verifyActive, apply, source, browser, steamEnabled, releaseCorrections, portraitSlug,
  presentationSlug, presentationId, steamPairs, projectionCapacity, requiresRatingReadback,
  recoverOnly = false, send = fetch, clock = Date.now }) {
  const now = clock();
  const active = { ...current.successor, routingVersion };
  if (current.source.kind !== "frozen-projection" || active.expiresAt - now <= stageWindow) return null;
  const accepted = await control.prepare(`SELECT target,candidate_sha256,accepted_utc FROM hosted_publication_transition
    WHERE predecessor=?`).bind(current.active.workerVersion).first();
  if (accepted?.target !== active.workerVersion || accepted.candidate_sha256 !== id || !accepted.accepted_utc ||
      await cloud.readDeployment() !== active.workerVersion) return null;
  if (recoverOnly && await cloud.readLatestVersion() === active.workerVersion) return null;
  const available = await control.prepare("SELECT 1 AS ok FROM sqlite_master WHERE name='hosted_static_asset_checkpoint'").bind().first();
  if (!available) return null;
  const checkpoint = await readHostedStaticCheckpoint(control, active.assetSha256, key);
  if (!checkpoint) return null;
  const state = await ledger.publicationState();
  assert.ok(state.epoch === active.epoch && state.pending === 0 &&
    migrationDigest([...state.denied].sort()) === migrationDigest([...current.denied].sort()),
  "Visibility changed before the automatic static build");
  const latest = await cloud.readLatestVersion();
  if (latest !== active.workerVersion) {
    if (portraitSlug || presentationSlug) return { outcome: "static-provider-inactive-upload-deferred" };
    const recovered = await recoverHostedStaticProvider({ active, activeCheckpoint: checkpoint, current, catalogue, state,
      latest, control, cloud, config, readToken, key, verifyActive, source, send, clock });
    if (!recovered) return { outcome: "static-provider-inactive-upload-deferred" };
    return apply ? recovered : { outcome: "static-provider-upload-recovery-verified", change: true,
      generation: recovered.candidate.successor.generation };
  }
  if (recoverOnly) return null;
  const metadata = source && await findProviderMetadata({
    db: catalogue, sql: source, active, state, now, steamEnabled, steamPairs, releaseCorrections, portraitSlug, presentationSlug,
  });
  if (metadata) {
    if (presentationId) assert.equal(metadata.refresh.id, presentationId, 'Reviewed presentation identity changed');
    const needsAdmission = metadataEntries(metadata.refresh).some(entry => entry.patch.cover_image || entry.patch.steam_review_summary);
    if (apply && needsAdmission && projectionCapacity && !await projectionCapacity()) {
      return { outcome: 'static-provider-awaits-projection-capacity' };
    }
    await verifyActive(active);
    const bundle = await readActiveModule({ config, cloud, readToken, active, send });
    const rendered = await renderProviderMetadata(catalogue, metadata, checkpoint, state, browser);
    const prepared = prepareMetadataAssets({ active, refresh: metadata.refresh, baseline: checkpoint, rendered, bundle, state });
    if (!apply) return { outcome: 'static-provider-metadata-verified', change: true, generation: prepared.plan.generation,
      fields: [...new Set(metadataEntries(metadata.refresh).flatMap(entry => Object.keys(entry.patch)))] };
    if (needsAdmission && projectionCapacity && !await projectionCapacity()) {
      return { outcome: 'static-provider-awaits-projection-capacity' };
    }
    const now = clock();
    prepared.updated.draft = { generation: prepared.plan.generation, predecessor: active.workerVersion, oldAssets: active.assetSha256,
      routingVersion, refresh: metadata.refresh, from: now, until: now + stageWindow, bundleSha256: hash(prepared.bundle) };
    await pruneStaticCheckpoints(control, current, prepared.release.assetSha256, hold);
    await retainHostedStaticCheckpoint(control, prepared.updated, prepared.release.assetSha256, active.assetSha256, key, hold, clock);
    await verifyActive(active);
    const staged = await stageHostedGeneration({ config, cloud, writeToken, active, release: prepared.release,
      hashes: prepared.updated.hashes, bundle: prepared.bundle, bundleSha256: hash(prepared.bundle), deadline: clock() + 90_000,
      clock, send, retainedPackage: prepared.retainedPackage });
    return { candidate: makeMetadataCandidate({ ...prepared, staged: staged.successor, current, from: now, until: now + stageWindow }),
      files: staged.files, transferred: staged.uploaded };
  }
  if (portraitSlug || presentationSlug) return null;
  const change = await renderProviderChange(catalogue, checkpoint, active, state, now, send);
  if (!change) {
    await verifyActive(active);
    return { outcome: "static-provider-checkpoint-verified", assets: Object.keys(checkpoint.hashes).length, change: false };
  }
  if (apply && requiresRatingReadback && projectionCapacity && !await projectionCapacity()) {
    return { outcome: 'static-provider-awaits-projection-capacity' };
  }
  const plan = planProviderStaticGeneration({ active, refresh: change.refresh, baseline: checkpoint.hashes,
    hashes: change.updated.hashes, state, expiresAt: active.expiresAt, now });
  await verifyActive(active);
  const bundle = await rebindBundle({ config, cloud, readToken, active, generation: plan.generation, send });
  if (!apply) return { outcome: "static-provider-candidate-verified", generation: plan.generation, change: true };
  change.updated.draft = { generation: plan.generation, predecessor: active.workerVersion,
    oldAssets: active.assetSha256, routingVersion, refresh: change.refresh, from: now, until: now + stageWindow,
    bundleSha256: hash(bundle) };
  await pruneStaticCheckpoints(control, current, plan.manifest.artifacts.static, hold);
  await retainHostedStaticCheckpoint(control, change.updated, plan.manifest.artifacts.static, active.assetSha256, key, hold, clock);
  await verifyActive(active);
  const staged = await stageHostedGeneration({ config, cloud, writeToken, active, release: { ...active,
    generation: plan.generation, assetSha256: plan.manifest.artifacts.static }, hashes: change.updated.hashes, bundle,
    bundleSha256: hash(bundle), deadline: clock() + 90_000, clock, send, retainedPackage: {
      manifest: change.updated.manifest, byHash: new Map([[change.asset.hash, { name: change.path, extension: ".html",
        size: change.asset.size }]]), bytesFor: name => {
        assert.equal(name, change.path, "Automatic upload requested an unprepared asset");
        return change.bytes;
      },
    } });
  return { candidate: providerStaticCandidate({ plan, staged: staged.successor, from: now, until: now + stageWindow },
    { ...current, active }, clock()), files: staged.files, transferred: staged.uploaded };
}
