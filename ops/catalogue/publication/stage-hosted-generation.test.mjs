import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createPublicationUploadManifest, stageHostedGeneration } from "./stage-hosted-generation.mjs";
import { validPublicationAssetPath } from "./plan-catalogue-generation.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";

const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const original = "09c5f36d-3f19-4fd4-b314-bcd5e6ce1544";
const successor = "cf652ba6-5360-4b95-86dc-c2d136d67c4d";
const recovery = "a20a9d3d-4960-4cf8-9141-9a06cf664bd0";
const config = { accountId: "a".repeat(32), visibilityDatabaseId: "202bc2c1-88b8-4bf1-96f6-fadbd1ca3274",
  workerName: "verdictgames-offline-scoped-preview" };
const release = { generation: "b".repeat(64), assetSha256: "c".repeat(64), sitemapSha256: "d".repeat(64), expiresAt: 10_000 };
const asset = { bytes: Buffer.from("<html>Verified release</html>"), file: "index.html" };
const staticFile = "sitemap.xml";
const sitemap = Buffer.from("<urlset />");
const bundle = Buffer.from("export default { fetch: () => new Response('test') };");

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "verdict-staged-release-"));
  t.after(() => { unlinkSync(join(directory, asset.file)); unlinkSync(join(directory, staticFile)); rmdirSync(directory); });
  writeFileSync(join(directory, asset.file), asset.bytes);
  writeFileSync(join(directory, staticFile), sitemap);
  const hashes = { [asset.file]: digest(asset.bytes), [staticFile]: digest(sitemap) };
  const active = { workerVersion: original, generation: "8".repeat(64), assetSha256: "9".repeat(64) };
  const worker = metadata => ({ resources: { script: { etag: digest(bundle), handlers: ["fetch"] },
    script_runtime: { assets: { raw_run_worker_first: true, serve_directly: false, html_handling: "none", base_path: "/" },
      usage_model: "standard", compatibility_date: "2026-12-02" }, bindings: [
      { type: "d1", name: "VISIBILITY", id: config.visibilityDatabaseId }, { type: "assets", name: "ASSETS" },
      { type: "secret_text", name: "SCOPED_SITEMAP_PUBLIC_API_KEY" },
      ...Object.entries(metadata).map(([name, text]) => ({ name, type: "plain_text", text })),
    ] } });
  const stagedVersions = new Map();
  let newest = original;
  const cloud = { readVersion: async version => version === original ? worker({
    PUBLIC_CATALOGUE_GENERATION: active.generation, SCOPED_PUBLIC_CATALOGUE_ENABLED: "1" }) : stagedVersions.get(version),
  readDeployment: async () => original, readLatestVersion: async () => newest };
  const reply = (result, status = 200) => Response.json({ success: true, result }, { status });
  const requests = [];
  const options = { config, cloud, writeToken: "fixture".repeat(4), active,
    release: { ...release, assetSha256: migrationDigest(hashes) }, directory, hashes, bundle,
    bundleSha256: digest(bundle), deadline: 5000, clock: () => 1,
    async send(url, { body, method, redirect }) {
      requests.push(url);
      assert.equal(method, "POST");
      assert.equal(redirect, "manual");
      if (url.endsWith("assets-upload-session")) {
        const { manifest } = JSON.parse(body);
        assert.deepEqual(Object.keys(manifest), ["/index.html", "/sitemap.xml"]);
        return reply({ jwt: "temporary.upload.fixture", buckets: [[manifest["/index.html"].hash]] });
      }
      if (url.endsWith("assets/upload?base64=true")) {
        assert.deepEqual(Buffer.from(await [...body.values()][0].text(), "base64"), asset.bytes);
        return reply({ jwt: "staged.completion.fixture" }, 201);
      }
      assert.ok(url.endsWith("versions?bindings_inherit=strict"));
      const metadata = JSON.parse(body.get("metadata"));
      assert.equal(metadata.assets.jwt, "staged.completion.fixture");
      assert.equal(metadata.assets.config.run_worker_first, true);
      assert.equal(metadata.bindings.find(binding => binding.name === "SCOPED_PUBLIC_CATALOGUE_ENABLED")?.text, "1");
      assert.deepEqual(metadata.bindings.find(binding => binding.name === "SCOPED_SITEMAP_PUBLIC_API_KEY"),
        { type: "inherit", name: "SCOPED_SITEMAP_PUBLIC_API_KEY" });
      assert.deepEqual(Buffer.from(await body.get(metadata.main_module).arrayBuffer()), bundle);
      newest = newest === original ? successor : recovery;
      stagedVersions.set(newest, worker(Object.fromEntries(metadata.bindings.filter(binding => binding.type === "plain_text")
        .map(({ name, text }) => [name, text]))));
      return reply({ id: newest });
    },
  };
  return { options, requests };
}

test("stages a complete manifest and transfers only the changed bytes the provider requests", async t => {
  const { options, requests } = fixture(t);
  const result = await stageHostedGeneration(options);
  assert.equal(result.successor.workerVersion, successor);
  assert.deepEqual([result.files, result.uploaded, result.transferredBytes], [2, 1, asset.bytes.length]);
  assert.equal(requests.length, 3);
  assert.equal(await options.cloud.readDeployment(), original);
});

test("rejects changed files and intervening uploads before any provider mutation", async t => {
  const { options, requests } = fixture(t);
  assert.throws(() => createPublicationUploadManifest(options.directory, { "../index.html": digest(asset.bytes) }), /path or digest/);
  await assert.rejects(stageHostedGeneration({ ...options, hashes: { [asset.file]: "0".repeat(64) } }), /Asset inventory differs/);
  writeFileSync(join(options.directory, asset.file), "changed after inspection");
  await assert.rejects(stageHostedGeneration(options), /asset bytes changed/);
  writeFileSync(join(options.directory, asset.file), asset.bytes);
  await assert.rejects(stageHostedGeneration({ ...options,
    cloud: { ...options.cloud, readLatestVersion: async () => successor } }), /moved before staging/);
  assert.deepEqual(requests, []);
});

test("stages exact corrected recovery bytes while the actual incumbent remains deployed", async t => {
  const { options, requests } = fixture(t);
  const staged = await stageHostedGeneration(options);
  const followup = { ...options, active: staged.successor, stagedFrom: options.active,
    release: { ...staged.successor, generation: "f".repeat(64) } };
  await assert.rejects(stageHostedGeneration({ ...followup,
    release: { ...followup.release, sitemapSha256: "0".repeat(64) } }), /Invalid changed-generation/);
  await assert.rejects(stageHostedGeneration({ ...followup, cloud: { ...options.cloud,
    readLatestVersion: async () => recovery } }), /moved before staging/);
  assert.equal(requests.length, 3);
  const result = await stageHostedGeneration(followup);
  assert.equal(result.successor.workerVersion, recovery);
  assert.equal(result.successor.assetSha256, staged.successor.assetSha256);
  assert.equal(await options.cloud.readDeployment(), original);
  assert.equal(requests.length, 6);
});

test("accepts the exact Next.js dynamic-route chunk names used by the current static export", () => {
  for (const route of ["game", "developers"]) {
    assert.equal(validPublicationAssetPath(`_next/static/chunks/app/${route}/[slug]/page-06af18bc4022714f.js`), true);
  }
  assert.equal(validPublicationAssetPath("game/[slug]/page-06af18bc4022714f.js"), false);
  assert.equal(validPublicationAssetPath("_next/static/chunks/app/game/[slug]/../page-06af18bc4022714f.js"), false);
});

test("a signed serving rollback stages the incumbent assets as a distinct immutable release", async t => {
  const { options, requests } = fixture(t);
  const projectionSha256 = "2".repeat(64);
  const active = { ...options.active, assetSha256: options.release.assetSha256, sitemapSha256: options.release.sitemapSha256,
    projectionSha256, routingVersion: "dpl_fixture", epoch: 0 };
  const rollback = { ...options.release, projectionSha256, routingVersion: active.routingVersion, epoch: active.epoch };
  await assert.rejects(stageHostedGeneration({ ...options, active, release: rollback }), /Invalid changed-generation/);
  await assert.rejects(stageHostedGeneration({ ...options, active, servingRollback: true,
    release: { ...rollback, projectionSha256: "3".repeat(64) } }), /Invalid changed-generation/);
  assert.deepEqual(requests, []);
  const staged = await stageHostedGeneration({ ...options, active, release: rollback, servingRollback: true });
  assert.equal(staged.successor.workerVersion, successor);
  assert.equal(await options.cloud.readDeployment(), original);
});

test("a reviewed inactive upload can pass its pin to serving rollback while production stays pinned", async t => {
  const { options, requests } = fixture(t);
  const priorUpload = (await stageHostedGeneration(options)).successor;
  const active = { ...options.active, assetSha256: priorUpload.assetSha256, sitemapSha256: priorUpload.sitemapSha256,
    projectionSha256: "a".repeat(64), routingVersion: "dpl_fixture", epoch: 2 };
  const rollback = { ...active, generation: "e".repeat(64), expiresAt: options.release.expiresAt };
  const handoff = { ...options, active, release: rollback, servingRollback: true, expectedLatest: priorUpload.workerVersion };
  await assert.rejects(stageHostedGeneration(handoff), /does not carry the accepted catalogue/);
  await assert.rejects(stageHostedGeneration({ ...handoff, trustedLatest: { ...priorUpload, assetSha256: "7".repeat(64) } }),
    /bindings differ/);
  assert.equal(requests.length, 3);
  const staged = await stageHostedGeneration({ ...handoff, trustedLatest: priorUpload });
  assert.equal(staged.successor.workerVersion, recovery);
  assert.equal(await options.cloud.readDeployment(), original);
});

test('version staging accepts explicit Wrangler OAuth and refuses mixed or malformed credentials', async t => {
  const { options, requests } = fixture(t);
  const token = 'fixture.session-for-local-test-only';
  const wranglerSession = { type: 'oauth', token };
  await assert.rejects(stageHostedGeneration({ ...options, wranglerSession }), /Invalid Wrangler/);
  await assert.rejects(stageHostedGeneration({ ...options, writeToken: token }), /Invalid changed/);
  const { writeToken, ...base } = options;
  assert.ok(writeToken);
  for (const invalid of [null,{type:'other',token},{type:'oauth',token:token+'\nHeader: invalid'}]){
    await assert.rejects(stageHostedGeneration({ ...base, wranglerSession:invalid }), /Invalid Wrangler/);
  }
  assert.equal(requests.length,0);
  const result = await stageHostedGeneration({ ...base, wranglerSession });
  assert.equal(result.successor.workerVersion,successor);
  assert.equal(await options.cloud.readDeployment(),original);
});

test("only immutable buckets have a longer timeout and respect the outer deadline", async t => {
  const seen = [];
  const real = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", ms => { seen.push(ms); return real(ms); });
  for (const limit of [120000, 17000]) {
    const {options} = fixture(t);
    await stageHostedGeneration({...options, release:{...options.release, expiresAt:150000}, deadline:limit + 1});
    assert.deepEqual(seen.splice(0), [20000,90000,20000].map(ms => Math.min(ms,limit)));
  }
});

test('settles only read replicas after a single immutable upload', async t => {
  const { options, requests } = fixture(t);
  const { readVersion, readLatestVersion } = options.cloud;
  let missing = true, stale = true;
  const waits = [];
  options.settle = async ms => waits.push(ms);
  options.cloud.readVersion = async id => {
    if (id === successor && missing) {
      missing = false;
      throw Error('Cloudflare renewal request returned HTTP 404');
    }
    return readVersion(id);
  };
  options.cloud.readLatestVersion = async () => {
    const actual = await readLatestVersion();
    if (actual === successor && stale) { stale = false; return original; }
    return actual;
  };
  assert.equal((await stageHostedGeneration(options)).successor.workerVersion, successor);
  assert.deepEqual(waits, [750, 1500, 1000]);
  assert.equal(requests.length, 3);
});

test('quota, drift, and persistent stale readback never repeat the upload', async t => {
  for (const reason of ['quota', 'drift', 'stale']) {
    const { options, requests } = fixture(t);
    const { readLatestVersion } = options.cloud;
    let waits = 0;
    options.settle = async () => { waits++; };
    options.cloud.readLatestVersion = async () => {
      const actual = await readLatestVersion();
      if (actual !== successor) return actual;
      if (reason === 'quota') throw Error('Cloudflare renewal request returned HTTP 429');
      return reason === 'drift' ? recovery : original;
    };
    await assert.rejects(stageHostedGeneration(options), /HTTP 429|moved/);
    assert.equal(requests.length, 3);
    assert.equal(waits, reason === 'stale' ? 4 : 1);
  }
});
