import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { createIdentityInventory } from "./visibility-export.mjs";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const redirectsPath = "src/lib/utils/game-slug-redirects.mjs";

export function prepareAliasSeed(source, incumbentRedirects) {
  const { before, games, aliases } = source;
  assert.match(before ?? "", /^[1-9]\d{0,19}$/, "Expected the independently reviewed source cutoff");
  assert.ok(Array.isArray(games) && games.length > 0 && games.length <= 20_000, "Invalid canonical inventory");
  assert.ok(aliases && typeof aliases === "object" && !Array.isArray(aliases) &&
    Object.keys(aliases).length <= 20_000, "Invalid alias inventory");
  assert.ok(incumbentRedirects && typeof incumbentRedirects === "object" && !Array.isArray(incumbentRedirects),
    "Invalid incumbent redirect map");
  for (const [alias, canonical] of Object.entries(incumbentRedirects)) {
    assert.ok(Object.hasOwn(aliases, alias) && aliases[alias] === canonical, "Incumbent redirect is unresolved: " + alias);
  }
  const { bySlug, byId } = createIdentityInventory(games, aliases);
  const rows = Object.keys(aliases).sort().map(alias => {
    const game_id = bySlug.get(alias);
    const canonical = byId.get(game_id).slug;
    assert.equal(aliases[alias], canonical, "Alias must point directly to a current canonical slug");
    return { alias, canonical, game_id };
  });
  const batches = [];
  for (let index = 0; index < rows.length; index += 100) batches.push(rows.slice(index, index + 100));
  return {
    before,
    canonicalSha256: migrationDigest(games.map(({ id, slug }) => [id, slug]).sort()),
    aliasSha256: migrationDigest(rows),
    canonicalCount: games.length,
    aliasCount: rows.length,
    batches,
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [sourcePath, expectedSourceHash, checkout, head, output] = process.argv.slice(2);
  assert.ok(sourcePath && checkout && output && /^[a-f0-9]{64}$/.test(expectedSourceHash ?? "") &&
    /^[a-f0-9]{40}$/.test(head ?? ""), "Supply the source inventory, reviewed SHA-256, incumbent checkout, exact commit and new plan");
  const source = readFileSync(sourcePath);
  assert.equal(sha256(source), expectedSourceHash, "Current source inventory digest differs");
  const redirectBytes = execFileSync("git", ["-C", checkout, "show", head + ":" + redirectsPath], { maxBuffer: 262_144 });
  const { GAME_DETAIL_SLUG_REDIRECTS } = await import("data:text/javascript;base64," + redirectBytes.toString("base64"));
  const aliasPlan = prepareAliasSeed(JSON.parse(source), GAME_DETAIL_SLUG_REDIRECTS);
  const plan = { ...aliasPlan, sourceSha256: expectedSourceHash, incumbentCommit: head, redirectModuleSha256: sha256(redirectBytes) };
  writeFileSync(output, JSON.stringify(plan, null, 2) + "\n", { flag: "wx" });
  console.log(JSON.stringify({ before: plan.before, aliases: plan.aliasCount, batches: plan.batches.length }));
}
