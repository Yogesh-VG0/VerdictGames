import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9-]{1,100}$/;
const sha = /^[a-f0-9]{64}$/;
const nonnegative = value => Number.isSafeInteger(value) && value >= 0;
const datasets = ["games", "aliases", "providers", "references", "aggregates"];
export const referenceTables = [
  "editorial_reviews", "explore_inputs", "game_sources", "list_items", "maintenance_item_due_state",
  "mobile_store_listings", "player_snapshots", "reviews", "steam_review_refresh_state", "steam_reviews", "user_games",
];
function strict(row, fields) {
  assert.ok(row && typeof row === "object" && !Array.isArray(row));
  assert.deepEqual(Object.keys(row).sort(), [...fields].sort(), "Unexpected or missing data fields");
}
const keys = {
  games(row) {
    strict(row, ["id", "slug", "visible", "developer", "metadataSha256", "discoverySha256"]);
    assert.ok(uuid.test(row.id) && slug.test(row.slug) && typeof row.visible === "boolean" &&
      typeof row.developer === "string" && row.developer.length <= 300 &&
      sha.test(row.metadataSha256) && sha.test(row.discoverySha256));
    return row.id;
  },
  aliases(row) {
    strict(row, ["slug", "id"]);
    assert.ok(slug.test(row.slug) && uuid.test(row.id));
    return row.slug;
  },
  providers(row) {
    strict(row, ["provider", "externalId", "id"]);
    assert.ok(["rawg", "igdb", "steam", "google_play", "app_store"].includes(row.provider) &&
      typeof row.externalId === "string" && /^[A-Za-z0-9_.-]{1,180}$/.test(row.externalId) && uuid.test(row.id));
    return row.provider + "/" + row.externalId;
  },
  references(row) {
    strict(row, ["table", "id", "count"]);
    assert.ok(referenceTables.includes(row.table) && uuid.test(row.id) && nonnegative(row.count));
    return row.table + "/" + row.id;
  },
  aggregates(row) {
    strict(row, ["id", "publicCount", "average"]);
    assert.ok(uuid.test(row.id) && Number.isSafeInteger(row.publicCount) && row.publicCount >= 5 &&
      typeof row.average === "number" && Number.isFinite(row.average) && row.average >= 0 && row.average <= 100);
    return row.id;
  },
};
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}
export const migrationDigest = value => createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
function verified(maps) {
  const slugs = new Map();
  for (const row of maps.games.values()) {
    assert.ok(!slugs.has(row.slug), "Duplicate canonical slug");
    slugs.set(row.slug, row.id);
  }
  for (const row of maps.aliases.values()) assert.ok(maps.games.has(row.id) && !slugs.has(row.slug), "Invalid canonical alias");
  for (const kind of ["providers", "references", "aggregates"]) {
    for (const row of maps[kind].values()) assert.ok(maps.games.has(row.id), "Missing stable game UUID");
  }
  for (const row of maps.aggregates.values()) assert.ok(maps.games.get(row.id).visible, "Withdrawn aggregate");
}
function manifest(revision, maps) {
  const counts = {};
  const hashes = {};
  for (const name of datasets) {
    const entries = [...maps[name]].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    counts[name] = entries.length;
    hashes[name] = migrationDigest(entries);
  }
  const visible = [...maps.games.values()].filter(row => row.visible);
  return { revision, counts, hashes, visibleCount: visible.length,
    visibleIdentitySha256: migrationDigest(visible.map(({ id, slug }) => [id, slug]).sort()),
    tombstonesSha256: migrationDigest([...maps.games.values()].filter(row => !row.visible).map(row => row.id).sort()) };
}

export function reconcileMigration(baseline, final, events, checkpoints) {
  strict(baseline, ["revision", ...datasets]);
  strict(final, ["revision", ...datasets]);
  for (const name of datasets) assert.ok(Array.isArray(baseline[name]) && Array.isArray(final[name]));
  assert.ok(nonnegative(baseline.revision) && nonnegative(final.revision) && final.revision >= baseline.revision);
  strict(checkpoints, ["H0", "H1", "Hfinal"]);
  for (const key of ["H0", "H1", "Hfinal"]) {
    strict(checkpoints[key], ["revision", "digest"]);
    assert.ok(nonnegative(checkpoints[key].revision) && sha.test(checkpoints[key].digest));
  }
  assert.ok(checkpoints.H0.revision === baseline.revision && checkpoints.Hfinal.revision === final.revision &&
    checkpoints.H1.revision >= baseline.revision && checkpoints.H1.revision <= final.revision, "Invalid fenced windows");
  const index = snapshot => Object.fromEntries(datasets.map(name => {
    const values = new Map(snapshot[name].map(row => [keys[name](row), row]));
    assert.equal(values.size, snapshot[name].length, "Duplicate " + name + " identity");
    return [name, values];
  }));
  const actual = index(baseline);
  const expected = index(final);
  verified(actual);
  verified(expected);
  function verifyCheckpoint(checkpoint, maps) {
    verified(maps);
    const value = manifest(checkpoint.revision, maps);
    assert.equal(migrationDigest(value), checkpoint.digest, "Independent checkpoint diverged");
    return value;
  }
  verifyCheckpoint(checkpoints.H0, actual);
  const observed = new Map();
  let revision = baseline.revision;
  let mid = revision === checkpoints.H1.revision ? verifyCheckpoint(checkpoints.H1, actual) : null;
  const retiredCanonical = new Map();
  for (const event of events) {
    strict(event, ["revision", "dataset", "operation", "key", "value"]);
    assert.ok(nonnegative(event.revision) && event.revision > baseline.revision && event.revision <= final.revision &&
      datasets.includes(event.dataset) && typeof event.key === "string" && ["put", "delete"].includes(event.operation));
    const digest = migrationDigest(event);
    if (observed.has(event.revision)) {
      assert.equal(observed.get(event.revision), digest, "Conflicting duplicate revision");
      continue;
    }
    assert.equal(event.revision, revision + 1, "Missing or out-of-order revision");
    const current = actual[event.dataset];
    if (event.operation === "put") {
      assert.equal(keys[event.dataset](event.value), event.key, "Event key and payload disagree");
      const prior = current.get(event.key);
      if (event.dataset === "aliases") assert.ok(!prior || prior.id === event.value.id, "An alias cannot change owners");
      if (event.dataset === "games" && prior && prior.slug !== event.value.slug) retiredCanonical.set(prior.slug, event.key);
      current.set(event.key, event.value);
    } else {
      assert.equal(event.value, null);
      assert.ok(!["games", "aliases"].includes(event.dataset) && current.delete(event.key), "Physical identity deletion or unknown event");
    }
    revision = event.revision;
    observed.set(revision, digest);
    if (revision === checkpoints.H1.revision) mid = verifyCheckpoint(checkpoints.H1, actual);
  }
  assert.equal(revision, final.revision, "Final fence not reached");
  assert.ok(mid, "Intermediate fence is missing");
  for (const [name, id] of retiredCanonical) assert.equal(actual.aliases.get(name)?.id, id, "Former slug must remain reserved");
  const candidate = verifyCheckpoint(checkpoints.Hfinal, actual);
  assert.deepEqual(candidate, verifyCheckpoint(checkpoints.Hfinal, expected), "Independent final snapshot disagrees");
  for (const row of baseline.games) assert.ok(actual.games.has(row.id), "Original UUID removed");
  return { mid, candidate, eventCount: observed.size, publishable: false };
}

export function describeMigrationSnapshot(snapshot) {
  const maps = Object.fromEntries(datasets.map(name => [name, new Map(snapshot[name].map(row => [keys[name](row), row]))]));
  for (const name of datasets) assert.equal(maps[name].size, snapshot[name].length);
  verified(maps);
  const value = manifest(snapshot.revision, maps);
  return { revision: snapshot.revision, digest: migrationDigest(value) };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [input, output] = process.argv.slice(2);
  const plan = JSON.parse(readFileSync(input, "utf8"));
  const receipt = reconcileMigration(plan.baseline, plan.final, plan.events, plan.checkpoints);
  writeFileSync(output, JSON.stringify(receipt, null, 2) + "\n", { flag: "wx" });
}
