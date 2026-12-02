import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { migrationDigest } from "./reconcile-current-data.mjs";
import { stagePlayerObservations } from "./stage-player-observations.mjs";

const utc = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(?:Z|\+00(?::00)?)$/;
const validDigest = /^[a-f0-9]{64}$/;

function observationInstant(value) {
  const match = utc.exec(value ?? "");
  assert.ok(match && Number.isFinite(Date.parse(value)), "Observation has an invalid UTC timestamp");
  const wholeSeconds = `${match[1]}T${match[2]}`;
  assert.equal(new Date(value).toISOString().slice(0, 19), wholeSeconds, "Observation timestamp was normalized to a different instant");
  return wholeSeconds + "." + (match[3] ?? "").padEnd(6, "0") + "Z";
}

function reviewedHistory(snapshot, expectedHash) {
  assert.ok(Array.isArray(snapshot?.rows) && snapshot.rows.length <= 250_000 && validDigest.test(expectedHash ?? "") &&
    migrationDigest(snapshot) === expectedHash, "Player-history input differs from the reviewed snapshot");
  const seen = new Set();
  for (let offset = 0; offset < snapshot.rows.length; offset += 128) {
    const chunk = snapshot.rows.slice(offset, offset + 128);
    stagePlayerObservations(chunk);
    for (const row of chunk) {
      assert.ok(!seen.has(row.id), "Observation appeared more than once in one source snapshot");
      seen.add(row.id);
      observationInstant(row.recorded_at);
    }
  }
  return snapshot.rows;
}

/** Stable observation IDs outrank dates or rounded counts. Preserve original
 * archive bytes for overlap so existing metered D1 batches remain resumable. */
export function reconcilePlayerHistory({ archive, newer, visibility, expected }) {
  const incumbent = reviewedHistory(archive, expected.archiveSha256);
  const recent = newer ? reviewedHistory(newer, expected.newerSha256) : [];
  assert.ok(validDigest.test(expected.visibilitySha256 ?? "") && migrationDigest(visibility) === expected.visibilitySha256 &&
    Array.isArray(visibility.ids) && new Set(visibility.ids).size === visibility.ids.length &&
    visibility.ids.every(id => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)), "Eligible history inventory was altered");
  if (newer) assert.ok(newer.authoritySha256 === expected.authoritySha256 && validDigest.test(expected.authoritySha256 ?? "") &&
    newer.revalidation === "current-source" && observationInstant(newer.cutoff) === observationInstant(expected.cutoff),
  "Newer candidate ranges require current-source revalidation");
  const cutoff = newer ? observationInstant(newer.cutoff) : null;
  const byId = new Map(incumbent.map(row => [row.id, row]));
  let overlap = 0;
  for (const row of recent) {
    assert.ok(observationInstant(row.recorded_at) <= cutoff, "Observation exceeds the reviewed cutoff");
    const matched = byId.get(row.id);
    if (!matched) { byId.set(row.id, row); continue; }
    assert.ok(row.game_id === matched.game_id && row.player_count === matched.player_count &&
      observationInstant(row.recorded_at) === observationInstant(matched.recorded_at), "Conflicting authoritative observation UUID");
    overlap++;
  }
  const eligible = new Set(visibility.ids);
  const visible = [...byId.values()].filter(row => eligible.has(row.game_id));
  // Archive rows retain their original order and literal timestamps.
  const missing = visible.slice(incumbent.filter(row => eligible.has(row.game_id)).length);
  const rows = visible.map(row => [row.id, row.game_id, observationInstant(row.recorded_at), row.player_count]);
  const historySha256 = migrationDigest(rows.sort(([left], [right]) => left.localeCompare(right)));
  const lastObservationAt = rows.reduce((latest, row) => latest === null || row[2] > latest ? row[2] : latest, null);
  const complete = newer?.complete === true && expected.eligibleCount === visible.length && lastObservationAt !== null && lastObservationAt <= cutoff;
  return { historySha256, eligibleCount: visible.length, archiveCount: incumbent.length,
    newerCount: recent.length, overlap, protectedNonpublic: byId.size - visible.length,
    verifiedZeros: visible.filter(row => row.player_count === 0).length, complete,
    newestCutoff: cutoff, lastObservationAt, visible, missing };
}

export function verifyPlayerHistoryHandoff(plan, hosted, writer) {
  assert.ok(plan.complete === true && hosted.historySha256 === plan.historySha256 && hosted.eligibleCount === plan.eligibleCount &&
    hosted.cutoff === plan.newestCutoff && writer.incumbentPaused === true && writer.replacementDisabled === true &&
    writer.lastIncumbentObservationAt === plan.lastObservationAt && writer.rollbackPreservesRows === true,
  "Complete persisted history and exclusive writer fencing are required for a handoff");
  return true;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [source, output] = process.argv.slice(2);
  assert.ok(source && output, "Supply private reviewed recovery input and new protected output path");
  const plan = reconcilePlayerHistory(JSON.parse(readFileSync(source, "utf8").replace(/^\uFEFF/, "")));
  writeFileSync(output, JSON.stringify(plan) + "\n", { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({ historySha256: plan.historySha256, eligibleCount: plan.eligibleCount,
    complete: plan.complete, newestCutoff: plan.newestCutoff, verifiedNewerWrites: plan.missing.length }));
}
