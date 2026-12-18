import { isSignedBrandAsset } from "../edge/signed-origin.mjs";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { staticRouteIdentityDigest, verifyPublicPreparedPage } from "./publish-dirty-catalogue.mjs";
import { createIdentityInventory, expectedCatalogue, inspectCompactVisibility } from "./visibility-export.mjs";
import { igdbInventoryPath } from "./plan-igdb-playtime.mjs";
import { panelPayload } from "./current-public-documents.mjs";
import { gameApiAssetPath, verifyGameApiAssets } from "./game-api-projections.mjs";
import { bindFullCatalogueStage } from "./stage-full-catalogue.mjs";
import { validSourceBinding } from "./read-dirty-public-projection.mjs";

const checksum = /^[0-9a-f]{64}$/;
const slug = /^[a-z0-9-]{1,100}$/;
const runtimePath = /^\/_next\/static\/.+\.(?:js|css|woff2?)$/;

// Keep the packed route inventory outside the queue body. The generation
// authenticates its digest. Hosted intake independently reads the D1 seals.
export function certifiedDocumentWindow(manifest, source, denied) {
  if (manifest.fullCatalogueStage === undefined && manifest.frozenDocumentsSha256 === undefined) {
    assert.ok(!source.frozenDocuments, "Unexpected frozen document inventory");
    const window = manifest.dirtySource;
    assert.ok(window?.publicDocuments === true && window?.distributionReceipt?.before === window?.before &&
      window?.distributionReceipt?.projectionDigest === window?.projectionDigest &&
      checksum.test(window?.distributionReceipt?.receiptDigest ?? ""), "Current D1 delivery receipt is required");
    return window;
  }
  const frozen = source.frozenDocuments;
  assert.ok(frozen?.kind === "frozen-documents-v1" && !manifest.dirtySource && !manifest.incumbentWithdrawal &&
    checksum.test(manifest.frozenDocumentsSha256 ?? "") && migrationDigest(frozen) === manifest.frozenDocumentsSha256 &&
    checksum.test(manifest.servingPlanSha256 ?? "") && checksum.test(manifest.servingStaticCheckpointSha256 ?? ""),
  "Missing or ambiguous frozen document binding");
  const stage = bindFullCatalogueStage(manifest, frozen.source, frozen.stage);
  const { projection } = source;
  assert.ok(projection?.before === stage.before && migrationDigest(projection) === stage.projectionSha256 &&
    migrationDigest(projection.games) === migrationDigest(source.games.filter(game => !denied.has(game.id))) &&
    frozen.deniedIdentitiesSha256 === migrationDigest(source.games.filter(game => denied.has(game.id))
      .map(({ id, slug }) => [id, slug]).sort()) &&
    frozen.projectionDigest === stage.projectionSha256 && frozen.gameApiAssets,
  "Frozen document projection changed");
  assert.deepEqual(frozen.seal, { before: stage.before, projectionDigest: stage.projectionSha256,
    visibleIdentitySha256: stage.visibleIdentitySha256, servingPlanSha256: manifest.servingPlanSha256 },
  "Frozen serving seal mismatch");
  return frozen;
}

export async function bindCurrentPublicDocuments(plan, directory, source, state, hashes, now = Date.now()) {
  const { manifest, generation } = plan;
  assert.ok(checksum.test(generation) && migrationDigest(manifest) === generation &&
    plan.manifestSha256 === generation && now < manifest.expiresAt, "Invalid current catalogue generation");
  assert.equal(migrationDigest(hashes), manifest.artifacts.static, "Assets differ from the publication plan");
  assert.equal(state.epoch, manifest.epoch, "Visibility epoch moved");
  assert.equal(migrationDigest([...state.denied].sort()), manifest.tombstonesSha256, "Withdrawal inventory changed");
  const origin = new URL(source.origin);
  assert.ok(origin.protocol === "https:" && origin.origin === source.origin, "Invalid public origin");
  const inventory = createIdentityInventory(source.games, source.aliases);
  const denied = new Set(state.denied);
  const window = certifiedDocumentWindow(manifest, source, denied);
  const visibleGames = source.games.filter(game => !denied.has(game.id));
  const identities = visibleGames.map(game => [game.id, game.slug]).sort();
  assert.equal(migrationDigest(identities), manifest.visibleIdentitySha256, "Public source identities changed");
  const activeAliases = Object.keys(source.aliases ?? {}).map(alias => [alias, inventory.bySlug.get(alias)])
    .filter(([, id]) => !denied.has(id)).sort(([left], [right]) => left.localeCompare(right));
  assert.deepEqual(activeAliases, window.aliasOwners, "Alias ownership inventory differs from the plan");
  assert.equal(staticRouteIdentityDigest(visibleGames, activeAliases), window.staticRouteIdentitySha256,
    "Developer routes or canonical alias inventory changed");
  const root = resolve(directory);
  await inspectCompactVisibility({ directory: root, origin: origin.origin, inventory, state, packageHashes: hashes });
  const documents = expectedCatalogue(inventory, state.denied).map(path => {
    const file = path + ".html";
    const markup = readFileSync(join(root, file.slice(1)), "utf8");
    const links = [...markup.matchAll(/<link\s+rel="canonical"\s+href="([^"]+)"/g)];
    assert.ok(links.length === 1 && links[0][1] === origin.origin + path, "Canonical document mismatch " + path);
    return [path, file];
  });
  const routes = new Set(documents.map(([path]) => path));
  const aliases = Object.entries(source.aliases ?? {}).flatMap(([alias, target]) =>
    slug.test(alias) && routes.has("/game/" + target) ? [["/game/" + alias, "/game/" + target]] : []);
  const runtime = Object.keys(hashes).map(path => "/" + path).filter(path => runtimePath.test(path) || isSignedBrandAsset(path));
  const igdbInventory = Object.hasOwn(hashes, igdbInventoryPath) ? window.igdbInventorySha256 : null;
  if (Object.hasOwn(hashes, igdbInventoryPath)) {
    assert.ok(checksum.test(igdbInventory) && hashes[igdbInventoryPath] === igdbInventory,
      "IGDB inventory lacks a certified current projection");
  }
  let gameApi = [];
  if (window.gameApiAssets || Object.keys(hashes).some(path => gameApiAssetPath.test(path))) {
    gameApi = verifyGameApiAssets(window.gameApiAssets, visibleGames, hashes, window.projectionDigest, manifest.expiresAt);
    if (manifest.frozenDocumentsSha256) {
      const related = gameApi.filter(([, asset]) => asset.kind === "related");
      assert.ok(related.length === visibleGames.length && gameApi.every(([, asset]) => asset.expiresAt > now),
        "Incomplete or expired frozen API inventory");
    }
    const visible = new Set(visibleGames.map(game => game.id));
    for (const [, asset] of gameApi) {
      const payload = panelPayload(asset, JSON.parse(readFileSync(join(root, asset.file.slice(1)), "utf8")));
      if (asset.kind !== "related") {
        assert.ok(payload.success === true && Object.hasOwn(payload.data, "requirements"), "Invalid requirements");
        continue;
      }
      const { all, quality } = payload;
      for (const items of [all, quality]) {
        assert.ok(Array.isArray(items) && items.length <= 12, "Invalid sealed recommendation pool");
        verifyPublicPreparedPage(JSON.stringify({ success: true, data: { items } }), visible);
      }
    }
  }
  const sitemaps = ["/sitemap.xml", "/sitemap-catalogue.xml"].filter(path => Object.hasOwn(hashes, path.slice(1)));
  return { origin: origin.origin, generation, expiresAt: manifest.expiresAt, documents, aliases, runtime, sitemaps,
    ...(gameApi.length && { gameApi }),
    ...(igdbInventory && { igdbInventory: { path: "/" + igdbInventoryPath, sha256: igdbInventory } }) };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [plan, directory, source, state, hashes, esbuild, output, mode] = process.argv.slice(2);
  assert.ok(output && (mode === undefined || mode === "--incumbent-route"),
    "Supply plan, compact export, source inventory, visibility state, asset hashes, esbuild and new output");
  const json = file => JSON.parse(readFileSync(file, "utf8"));
  const candidate = json(plan);
  const inventory = json(source);
  if (mode === "--incumbent-route") {
    const binding = candidate.manifest?.dirtySource?.sourceBinding;
    assert.ok(validSourceBinding(binding), "The incumbent route requires a certified source authority");
    assert.deepEqual(inventory.sourceBinding, binding, "The public inventory belongs to a different source authority");
  }
  const release = await bindCurrentPublicDocuments(candidate, directory, inventory, json(state), json(hashes));
  const entry = mode ? "createCurrentPublicRoute" : "createCurrentPublicDocuments";
  const { build } = await import(pathToFileURL(esbuild).href);
  const bundle = await build({
    stdin: { resolveDir: import.meta.dirname, contents: `
      import { ${entry} } from "./current-public-documents.mjs";
      export default ${entry}(${JSON.stringify(release)});` },
    bundle: true, minify: true, format: "esm", write: false,
  });
  writeFileSync(output, bundle.outputFiles[0].contents, { flag: "wx" });
}
