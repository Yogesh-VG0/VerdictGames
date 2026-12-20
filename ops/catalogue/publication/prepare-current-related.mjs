import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { offlineRanking } from "./offline-ranking.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { packGameApiAssets, prepareGameApiAssets, regeneratePackedPanels } from "./game-api-projections.mjs";

const [receiptPath, projectionPath, incumbent, esbuild, output, apiScope, assetDirectory] = process.argv.slice(2);
assert.ok(output, "Supply the D1 materialization receipt, exact public projection, incumbent checkout, esbuild and new private output");
assert.equal(Boolean(apiScope), Boolean(assetDirectory), "Supply both the reviewed API scope and compact asset directory");
const json = file => JSON.parse(readFileSync(file, "utf8"));
const receipt = json(receiptPath);
const source = readFileSync(projectionPath);
const projection = JSON.parse(source);
const now = Date.now();
assert.ok(receipt.before === projection.before && receipt.projectionDigest === migrationDigest(projection),
  "D1 materialization projection mismatch");
const { games } = projection;
assert.ok(games.length > 0 && games.length <= 20_000);
const visible = new Set(games.map(game => game.id));
assert.equal(visible.size, games.length, "Duplicate catalogue identity");
assert.equal(receipt.visibleIdentitySha256, migrationDigest(games.map(game => [game.id, game.slug]).sort()),
  "D1 materialization identity mismatch");
const ranked = await offlineRanking(incumbent, esbuild, apiScope);
if (apiScope) {
  const { ids, steam, expiresAt, pack, unchangedInventory } = json(apiScope);
  if (unchangedInventory !== undefined) {
    assert.ok(pack === true && ids === undefined && steam === undefined);
    const {previous,hashes,assetSha256}=json(unchangedInventory);
    assert.equal(migrationDigest(hashes),assetSha256);
    const result=regeneratePackedPanels({projection,receipt,rank:ranked.precomputeRelatedRankings,
      previous,hashes,now,expiresAt});
    assert.ok(Date.now() < expiresAt - 3600000);
    writeFileSync(output, JSON.stringify(result), {flag:"wx",mode:0o600});
    console.log(JSON.stringify({unchangedPacks:Object.keys(result.receipt.files).length,
      panels:result.gameApi.length,expiresAt}));
    process.exit(0);
  }
  const single = prepareGameApiAssets({ projection, receipt, ids, steam, expiresAt, now,
    rank: ranked.precomputeRelatedRankings, parseRequirements: ranked.extractSystemRequirements });
  const prepared = pack === true ? packGameApiAssets(single) : single;
  for (const [path, body] of prepared.assets) {
    const target = join(assetDirectory, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, body, { flag: "wx" });
  }
  writeFileSync(output, JSON.stringify(prepared.receipt, null, 2), { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({ projectionDigest: receipt.projectionDigest, files: prepared.assets.size }));
  process.exit(0);
}
const { precomputeRelatedGames } = ranked;
const related = precomputeRelatedGames(games, now);
assert.equal(related.length, visible.size, "Relationship data is incomplete");
assert.equal(new Set(related.map(([id]) => id)).size, visible.size, "Duplicate relationship source");
for (const [id, ids] of related) {
  assert.ok(visible.has(id) && ids.length <= 4 && new Set(ids).size === ids.length &&
    ids.every(peer => visible.has(peer) && peer !== id), "Relationship contains an invalid or withdrawn identity");
}
const payload = JSON.stringify({ asOf: now, sourceSha256: createHash("sha256").update(source).digest("hex"), related });
writeFileSync(output, payload, { flag: "wx", mode: 0o600 });
console.log(JSON.stringify({ projectionDigest: receipt.projectionDigest, games: games.length, bytes: Buffer.byteLength(payload),
  sha256: createHash("sha256").update(payload).digest("hex") }));
