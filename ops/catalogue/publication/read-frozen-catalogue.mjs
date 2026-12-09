import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as pause } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { readSupabaseHostMetrics } from "../../../scripts/lib/supabase-host-metrics.mjs";
import { openCampaignJournal } from "./public-capture-campaign.mjs";
import { cataloguePageSizes, readOfflineCataloguePage } from "./read-offline-catalogue.mjs";
import { assertPilotMemory, assertReadResourceBudget, createPacedHostObserver, readHostSample } from "./source-read-admission.mjs";

const project = "vjzsvnaswronkctazarn";
const tables = [
  "catalogue_mutation.slug_owner", "public.editorial_reviews", "public.explore_inputs", "public.game_sources",
  "public.games", "public.list_items", "public.lists", "public.mobile_store_listings", "public.player_snapshots",
  "public.reviews", "public.steam_review_refresh_state", "public.steam_reviews",
];
const datasets = Object.keys(cataloguePageSizes);
const snapshotPattern = /^[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{1,8}$/i;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9-]{1,100}$/;
const sha = /^[a-f0-9]{64}$/;
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const byteLimit = 100 * 1024 ** 2;

export function validateFreezeEvidence(evidence, now = Date.now()) {
  const opened = Date.parse(evidence?.verifiedAt);
  const expires = Date.parse(evidence?.expiresAt);
  const diskAt = Date.parse(evidence?.diskIo?.observedAt);
  const balance = evidence?.diskIo?.balance;
  assert.ok(evidence?.kind === "offline-public-writer-freeze-v1" && evidence.projectRef === project &&
    /^[a-f0-9]{40}$/.test(evidence.commit ?? "") && opened <= now && expires > now &&
    expires - opened <= 15 * 60_000 && sha.test(evidence.controlsReceiptSha256 ?? "") &&
    evidence.ingressClosed === true && evidence.directApiWritesDenied === true &&
    evidence.scheduledWritersStopped === true && evidence.restorePathVerified === true &&
    Number.isFinite(balance) && balance >= 25 && balance <= 100 && diskAt <= now && now - diskAt <= 300_000,
  "Require recent, verified writer-freeze and rollback evidence");
  return expires;
}

export function pinnedFile(path, expectedHash) {
  assert.match(expectedHash ?? "", sha, "Supply the reviewed file hash");
  const bytes = readFileSync(path);
  assert.equal(digest(bytes), expectedHash, "Input differs from the reviewed file");
  return JSON.parse(bytes);
}

export function validateLease(lease) {
  assert.ok(lease?.kind === "offline-frozen-snapshot-v1" && lease.projectRef === project &&
    /^[a-f0-9]{40}$/.test(lease.commit ?? "") && sha.test(lease.freezeReceiptSha256 ?? "") &&
    snapshotPattern.test(lease.snapshot ?? "") && Number.isSafeInteger(lease.holderPid) &&
    lease.holderPid > 0 && uuid.test(lease.holderId ?? "") && Number.isFinite(Date.parse(lease.expiresAt)),
  "Invalid snapshot lease");
}

function ensureLive(lease) {
  assert.ok(Date.now() < Date.parse(lease.expiresAt), "Writer-freeze lease expired");
}

export function appendFrozenPage(state, dataset, rows) {
  assert.equal(dataset, datasets[state.dataset], "Snapshot page order changed");
  assert.ok(Array.isArray(rows) && rows.length <= cataloguePageSizes[dataset], "Invalid keyset page size");
  const bytes = Buffer.byteLength(JSON.stringify(rows));
  assert.ok(bytes <= 2_000_000 && state.bytes + bytes <= byteLimit, "Snapshot page or total exceeds its byte budget");
  let cursor = state.cursor;
  for (const row of rows) {
    const id = dataset === "games" ? row.game?.id : row.id;
    assert.ok(uuid.test(id) && (cursor === null || cursor < id), "Snapshot cursor did not advance");
    cursor = id;
  }
  const finished = rows.length < cataloguePageSizes[dataset];
  return { dataset: state.dataset + Number(finished), cursor: finished ? null : cursor, bytes: state.bytes + bytes };
}

export async function openSource() {
  const url = new URL(process.env.VERDICT_FROZEN_SOURCE_URL ?? "");
  assert.ok(["postgres:", "postgresql:"].includes(url.protocol) && url.hostname === "db." + project + ".supabase.co" &&
    url.pathname === "/postgres" && (!url.port || url.port === "5432") && !url.search && !url.hash &&
    process.env.NODE_EXTRA_CA_CERTS, "Require the reviewed incumbent direct TLS endpoint");
  const { default: postgres } = await import("postgres");
  return postgres(url.href, { max: 1, connect_timeout: 4, idle_timeout: 2, prepare: false, ssl: { rejectUnauthorized: true } });
}

export async function holdSnapshot(sql, evidence, evidenceHash, path) {
  const expires = validateFreezeEvidence(evidence);
  const holderId = randomUUID();
  await sql.begin("isolation level repeatable read", async tx => {
    await tx`SET LOCAL lock_timeout = '250ms'`;
    await tx`SET LOCAL statement_timeout = '1500ms'`;
    await tx`SET LOCAL transaction_timeout = '15min'`;
    await tx`SET LOCAL idle_in_transaction_session_timeout = '15min'`;
    await tx.unsafe("SET LOCAL application_name = 'vg-offline-" + holderId + "'");
    // This transaction performs no data writes. A SHARE lock blocks catalogue writers.
    await tx.unsafe("LOCK TABLE " + tables.join(", ") + " IN SHARE MODE NOWAIT");
    validateFreezeEvidence(evidence);
    const [state] = await tx`SELECT pg_backend_pid() AS pid, pg_export_snapshot() AS snapshot`;
    const lease = {
      kind: "offline-frozen-snapshot-v1", projectRef: project, commit: evidence.commit,
      freezeReceiptSha256: evidenceHash, holderPid: state.pid, holderId, snapshot: state.snapshot,
      expiresAt: new Date(expires).toISOString(),
    };
    validateLease(lease);
    const bytes = JSON.stringify(lease);
    writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
    const leaseHash = digest(bytes);
    console.log(JSON.stringify({ state: "snapshot-open", leaseSha256: leaseHash, expiresAt: lease.expiresAt }));
    const release = path + ".release";
    while (expires > Date.now()) {
      if (existsSync(release)) {
        assert.equal(readFileSync(release, "utf8").trim(), leaseHash, "Invalid snapshot release marker");
        break;
      }
      await pause(Math.min(1_000, Math.max(0, expires - Date.now())));
    }
  });
}

async function assertSourceLocks(tx, lease) {
  const rows = await tx`SELECT n.nspname || '.' || c.relname AS relation, l.pid, l.mode, l.granted,
    a.application_name FROM pg_locks l JOIN pg_class c ON c.oid=l.relation
    JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_stat_activity a ON a.pid=l.pid
    WHERE n.nspname || '.' || c.relname IN ${tx(tables)}`;
  const held = new Set(rows.filter(row => row.pid === lease.holderPid && row.mode === "ShareLock" && row.granted &&
    row.application_name === "vg-offline-" + lease.holderId).map(row => row.relation));
  assert.ok(tables.every(table => held.has(table)), "Source is outside the verified snapshot freeze");
  assert.ok(rows.every(row => row.granted), "A locked catalogue relation has a waiting operation");
}

export async function withinSnapshot(sql, lease, read) {
  ensureLive(lease);
  return sql.begin("isolation level repeatable read read only", async tx => {
    await tx`SET LOCAL lock_timeout = '250ms'`;
    await tx`SET LOCAL statement_timeout = '1500ms'`;
    await tx`SET LOCAL transaction_timeout = '4500ms'`;
    await tx`SET LOCAL timezone = 'UTC'`;
    await tx.unsafe("SET TRANSACTION SNAPSHOT '" + lease.snapshot + "'");
    await assertSourceLocks(tx, lease);
    const result = await read(tx);
    ensureLive(lease);
    return result;
  });
}

export function hostObserver(metricsKey) {
  const sample = async () => {
    const metrics = await readSupabaseHostMetrics(metricsKey);
    assertPilotMemory(metrics);
    const stamp = /^node_time_seconds(?:\{[^}]*\})?\s+(\S+)/m.exec(metrics);
    assert.ok(stamp && Math.abs(Date.now() / 1000 - Number(stamp[1])) < 75, "Stale source host measurements");
    return readHostSample(metrics, performance.now());
  };
  return sample().then(initial => createPacedHostObserver({ initial, sample, validate: assertReadResourceBudget }));
}

const empty = { dataset: 0, cursor: null, bytes: 0 };

function journalPages(directory, key, leaseHash) {
  return sequence => openCampaignJournal(join(directory, `page-${sequence.toString().padStart(5, "0")}.enc`),
    key, digest(leaseHash + "/" + sequence));
}

export async function withSnapshotLock(path, run) {
  const lock = new DatabaseSync(path);
  try {
    // OS-backed lock releases even if the reader is interrupted.
    lock.exec("BEGIN EXCLUSIVE");
    try { return await run(); }
    finally { lock.exec("ROLLBACK"); }
  } finally {
    lock.close();
  }
}

function replay(page, collect = () => {}) {
  let state = empty;
  let sequence = 0;
  for (;;) {
    const stored = page(sequence).load();
    if (stored === null) return { state, sequence };
    assert.equal(stored.sequence, sequence, "Unexpected page number");
    state = appendFrozenPage(state, stored.dataset, stored.rows);
    collect(stored);
    sequence++;
  }
}

async function readSnapshot(sql, lease, directory, leasePath, leaseHash, key, metricsKey) {
  const page = journalPages(directory, key, leaseHash);
  const observer = await hostObserver(metricsKey);
  await observer.awaitRefresh();
  const { sequence, state } = replay(page);
  let next = sequence;
  let progress = state;
  let sampledAt = Date.now();
  while (progress.dataset < datasets.length) {
    const dataset = datasets[progress.dataset];
    if (Date.now() - sampledAt >= 10_000) {
      await observer.observe();
      sampledAt = Date.now();
    }
    const rows = await withinSnapshot(sql, lease, tx => readOfflineCataloguePage(tx, dataset, progress.cursor));
    progress = appendFrozenPage(progress, dataset, rows);
    const destination = page(next);
    assert.equal(destination.load(), null, "Unexpected existing snapshot page");
    destination.save({ sequence: next, dataset, rows });
    next++;
  }
  // Close qualification with an advancing host sample while the writer freeze is still valid.
  await observer.awaitRefresh();
  const registry = await withinSnapshot(sql, lease, tx => tx`SELECT slug, game_id FROM catalogue_mutation.slug_owner ORDER BY slug LIMIT 20001`);
  assert.ok(registry.length <= 20_000 && registry.every(row => slug.test(row.slug) && uuid.test(row.game_id)),
    "Unexpected source alias inventory");
  const seal = openCampaignJournal(join(directory, "complete.enc"), key, digest(leaseHash + "/complete"));
  assert.equal(seal.load(), null, "Snapshot is already sealed");
  seal.save({ pages: next, bytes: progress.bytes, registry, completedAt: new Date().toISOString() });
  writeFileSync(leasePath + ".release", leaseHash, { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({ state: "snapshot-sealed", pages: next, bytes: progress.bytes }));
}

export function reconcileFrozenAliases(games, registry, legacy) {
  assert.ok(Array.isArray(legacy), "Expected reviewed legacy aliases");
  const byId = new Set(games.map(row => row.id));
  const bySlug = new Map(games.map(row => [row.slug, row.id]));
  const owners = new Map();
  for (const { slug: name, game_id } of [...registry, ...legacy.map(row => ({ slug: row.slug, game_id: row.id }))]) {
    assert.ok(slug.test(name) && uuid.test(game_id), "Invalid alias ownership entry");
    assert.ok(!owners.has(name) || owners.get(name) === game_id, "Conflicting alias owners");
    owners.set(name, game_id);
    if (bySlug.has(name)) assert.equal(bySlug.get(name), game_id, "Canonical slug conflicts with prior ownership");
  }
  const aliases = [];
  const retired = [];
  for (const [slug, id] of owners) {
    if (!byId.has(id)) retired.push({ slug, id });
    else if (!bySlug.has(slug)) aliases.push({ slug, id });
  }
  return { aliases, retired };
}

function materializeSnapshot(lease, directory, leaseHash, key, aliasPath, output) {
  const readStartedAt = new Date().toISOString();
  const seal = openCampaignJournal(join(directory, "complete.enc"), key, digest(leaseHash + "/complete")).load();
  assert.ok(seal, "Snapshot has no complete host and freeze verification");
  const data = { games: [], players: [], mobile: [] };
  const { state, sequence } = replay(journalPages(directory, key, leaseHash),
    ({ dataset, rows }) => data[dataset].push(...rows));
  assert.ok(state.dataset === datasets.length && sequence === seal.pages && state.bytes === seal.bytes, "Incomplete encrypted snapshot");
  const mobile = [...new Map(data.mobile.map(({ game_id, store, is_verified }) =>
    [game_id + "/" + store, { game_id, store, is_verified }])).values()];
  const games = data.games.map(row => row.game);
  const { aliases, retired } = reconcileFrozenAliases(games, seal.registry, JSON.parse(readFileSync(aliasPath, "utf8")));
  const source = {
    commit: lease.commit, freezeReceiptSha256: lease.freezeReceiptSha256, readId: randomUUID(),
    readStartedAt, readCompletedAt: new Date().toISOString(),
  };
  writeFileSync(output, JSON.stringify({ schemaVersion: 1, kind: "frozen-public-catalogue", source,
    games, players: data.players, mobile, aliases,
  }), { flag: "wx", mode: 0o600 });
  writeFileSync(output + ".retired-owners.json", JSON.stringify(retired), { flag: "wx", mode: 0o600 });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [command, approval, approvalHash, target, aliasPath, output] = process.argv.slice(2);
  assert.ok(["hold", "read", "materialize"].includes(command) && target,
    "Use hold freeze.json hash lease.json, read lease.json hash encrypted-directory, or materialize lease.json hash encrypted-directory reviewed-aliases.json private-output.json");
  const pinned = pinnedFile(approval, approvalHash);
  if (command !== "hold") validateLease(pinned);
  if (command === "hold") validateFreezeEvidence(pinned);
  const key = Buffer.from(process.env.VERDICT_FROZEN_SNAPSHOT_KEY ?? "", "base64");
  const metricsKey = process.env.SUPABASE_METRICS_API_KEY;
  if (command !== "hold") assert.equal(key.length, 32, "Supply the protected 32-byte snapshot key");
  if (command === "read") assert.ok(metricsKey, "Supply the incumbent Metrics API credential");
  if (command === "materialize") {
    assert.ok(aliasPath && output, "Supply reviewed aliases and a new private output path");
    try { materializeSnapshot(pinned, target, approvalHash, key, aliasPath, output); }
    finally { key.fill(0); }
  } else {
    const sql = await openSource();
    try {
      if (command === "hold") await holdSnapshot(sql, pinned, approvalHash, target);
      else await withSnapshotLock(resolve(target, "snapshot-lock.sqlite"), () => readSnapshot(sql, pinned, target, approval, approvalHash, key, metricsKey));
    } finally {
      key.fill(0);
      await sql.end({ timeout: 1 });
    }
  }
}
