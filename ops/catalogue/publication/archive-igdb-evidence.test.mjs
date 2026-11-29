import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { archiveIgdbEvidence, verifyIgdbWorkflowArtifact } from "./archive-igdb-evidence.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const payload = credit => Buffer.from(JSON.stringify({ published: false, evidence: [{ credit }] }));

test("downloads only the bounded artifact from a successful native IGDB collection", () => {
  const run = { id: 123, path: ".github/workflows/scheduled-maintenance.yml", event: "schedule", head_branch: "main",
    head_repository: { full_name: "Yogesh-VG0/VerdictGames" }, status: "completed" };
  const jobs = [{ name: "igdb-evidence", conclusion: "success" }];
  const artifact = { name: "igdb-maintenance-evidence", expired: false, size_in_bytes: 512 };
  assert.doesNotThrow(() => verifyIgdbWorkflowArtifact(run, jobs, [artifact], "123"));
  assert.throws(() => verifyIgdbWorkflowArtifact({ ...run, event: "pull_request" }, jobs, [artifact], "123"), /native main/);
  assert.throws(() => verifyIgdbWorkflowArtifact(run, [], [artifact], "123"), /collection job/);
  assert.throws(() => verifyIgdbWorkflowArtifact(run, jobs, [artifact, artifact], "123"), /one bounded/);
});

test("preserves immutable provider evidence per run and verifies an exact retry", () => {
  const root = mkdtempSync(join(tmpdir(), "igdb-history-"));
  const destination = join(root, "123", "igdb-evidence.json");
  try {
    const first = payload(20);
    const changed = payload(25);
    assert.equal(archiveIgdbEvidence(first, hash(first), "123", root).archived, true);
    assert.equal(archiveIgdbEvidence(first, hash(first), "123", root).archived, false);
    assert.throws(() => archiveIgdbEvidence(changed, hash(first), "123", root), /checksum differs/);
    assert.throws(() => archiveIgdbEvidence(changed, hash(changed), "123", root), /different archived evidence/);
    assert.deepEqual(readFileSync(destination), first);
  } finally {
    unlinkSync(destination);
    rmdirSync(join(root, "123"));
    rmdirSync(root);
  }
});
