import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { currentIgdbInventory, prepareIgdbRefreshCohort } from "./plan-igdb-playtime.mjs";

if (process.argv[2] === "--inventory") {
  const [, , , projectionPath, output] = process.argv;
  assert.ok(output, "Supply the exact prepared projection and a new inventory file");
  const bytes = currentIgdbInventory(JSON.parse(readFileSync(projectionPath, "utf8")));
  writeFileSync(output, bytes, { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({ sha256: createHash("sha256").update(bytes).digest("hex") }));
  process.exit(0);
}

const [planPath, projectionPath, evidencePath, evidenceSha, output] = process.argv.slice(2);
assert.ok(output && /^[a-f0-9]{64}$/.test(evidenceSha ?? ""), "Supply exact plan, projection, prior evidence, evidence SHA and new output");
const plan = JSON.parse(readFileSync(planPath, "utf8"));
const projection = JSON.parse(readFileSync(projectionPath, "utf8"));
const historyBytes = readFileSync(evidencePath);
assert.equal(createHash("sha256").update(historyBytes).digest("hex"), evidenceSha, "Prior evidence checksum changed");
const history = JSON.parse(historyBytes);
assert.ok(history.published === false && Array.isArray(history.evidence) && history.evidence.length <= 20_000,
  "Invalid read-only evidence history");
const receipt = plan.manifest.dirtySource?.distributionReceipt;
assert.ok(receipt?.projectionDigest === migrationDigest(projection) && plan.generation === migrationDigest(plan.manifest) &&
  plan.manifestSha256 === plan.generation && plan.manifest.expiresAt > Date.now(), "Projection has no matching live delivery plan");
const { games, pending, priorChecks } = prepareIgdbRefreshCohort(projection, receipt, history);
const payload = JSON.stringify({ games });
writeFileSync(output, payload, { flag: "wx", mode: 0o600 });
console.log(JSON.stringify({ due: pending, nextBatch: games.length, priorChecks,
  sha256: createHash("sha256").update(payload).digest("hex") }));
