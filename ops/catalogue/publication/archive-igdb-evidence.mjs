import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const privateArchive = fileURLToPath(new URL("../../../.private-evidence/igdb/", import.meta.url));
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const repo = "Yogesh-VG0/VerdictGames";
const artifactName = "igdb-maintenance-evidence";

export function verifyIgdbWorkflowArtifact(run, jobs, artifacts, runId) {
  assert.ok(String(run.id) === runId && run.path === ".github/workflows/scheduled-maintenance.yml"
    && run.event === "schedule" && run.head_branch === "main" && run.head_repository?.full_name === repo
    && run.status === "completed" && jobs.some(job => job.name === "igdb-evidence" && job.conclusion === "success"),
  "IGDB evidence must come from a successful native main collection job");
  const matches = artifacts.filter(artifact => artifact.name === artifactName && artifact.expired === false);
  assert.ok(matches.length === 1 && matches[0].size_in_bytes > 0 && matches[0].size_in_bytes <= 4 * 1024 * 1024,
    "Expected one bounded, unexpired IGDB evidence artifact");
}

function downloadIgdbEvidence(runId, expected) {
  assert.match(runId ?? "", /^[1-9]\d{0,19}$/);
  assert.match(expected ?? "", /^[a-f0-9]{64}$/);
  const gh = args => execFileSync("gh", args, { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 2 * 1024 * 1024 });
  const run = JSON.parse(gh(["api", `repos/${repo}/actions/runs/${runId}`]));
  const { jobs } = JSON.parse(gh(["api", `repos/${repo}/actions/runs/${runId}/jobs?per_page=100`]));
  const { artifacts } = JSON.parse(gh(["api", `repos/${repo}/actions/runs/${runId}/artifacts?per_page=100`]));
  verifyIgdbWorkflowArtifact(run, jobs, artifacts, runId);
  const stagingRoot = resolve(tmpdir());
  const directory = mkdtempSync(join(stagingRoot, "verdict-igdb-evidence-"));
  assert.equal(dirname(resolve(directory)), stagingRoot, "Unexpected download directory");
  try {
    gh(["run", "download", runId, "--repo", repo, "--name", artifactName, "--dir", directory]);
    return archiveIgdbEvidence(readFileSync(join(directory, "igdb-evidence.json")), expected, runId);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export function archiveIgdbEvidence(bytes, expected, runId, root = privateArchive) {
  assert.match(runId ?? "", /^[1-9]\d{0,19}$/, "Supply the verified GitHub workflow run ID");
  assert.match(expected ?? "", /^[a-f0-9]{64}$/, "Supply the independently verified SHA-256");
  assert.ok(bytes.length <= 16 * 1024 * 1024, "Evidence exceeds the existing artifact budget");
  assert.equal(sha256(bytes), expected, "Provider evidence checksum differs");
  const history = JSON.parse(bytes);
  assert.ok(history.published === false && Array.isArray(history.evidence) && history.evidence.length <= 20_000,
    "Invalid read-only IGDB evidence");
  const dir = join(root, runId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const destination = join(dir, "igdb-evidence.json");
  const staged = join(dir, ".evidence-" + randomUUID());
  let archived = false;
  try {
    writeFileSync(staged, bytes, { flag: "wx", mode: 0o600 });
    try {
      linkSync(staged, destination);
      archived = true;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      assert.equal(sha256(readFileSync(destination)), expected, "Run already has different archived evidence");
    }
  } finally {
    try { unlinkSync(staged); } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  return { runId, sha256: expected, records: history.evidence.length, archived };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [artifact, expected, runId] = process.argv.slice(2);
  assert.ok(artifact && expected && runId, "Supply the private artifact, reviewed SHA-256 and verified workflow run ID");
  console.log(JSON.stringify(artifact === "--download"
    ? downloadIgdbEvidence(runId, expected)
    : archiveIgdbEvidence(readFileSync(artifact), expected, runId)));
}
