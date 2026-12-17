import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { setTimeout as pause } from "node:timers/promises";
import {
  assertCatalogueCaptureVisibility, assertClosingRowBudget, censusLimit, indexCatalogueBaseline, readCatalogueVersionBinding,
  readCatalogueVersionPage, reconstructCataloguePage, versionedDatasets,
} from "./catalogue-row-versions.mjs";
import { openCampaignJournal } from "./public-capture-campaign.mjs";
import { cataloguePageSizes } from "./read-offline-catalogue.mjs";
import {
  hostObserver, openSource, pinnedFile, reconcileFrozenAliases, validateFreezeEvidence, validateLease, withinSnapshot, withSnapshotLock,
} from "./read-frozen-catalogue.mjs";
import { verifyFrozenReadbacks } from "./offline-catalogue-staging.mjs";
import { buildDirtyD1Artifact } from "./build-dirty-d1-artifact.mjs";
import { catalogueDeveloperSlugs } from "./visibility-export.mjs";
import { migrationDigest } from "./reconcile-current-data.mjs";

const project = "vjzsvnaswronkctazarn";
const role = "catalogue_projection_capture";
const sha = /^[a-f0-9]{64}$/;
const commit = /^[a-f0-9]{40}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const datasets = Object.keys(versionedDatasets);
const maxBytes = 85 * 2 ** 20;
const minimumSpacingMs = 1450;
const restorationReserve = 75_000;

function validateApproval(approval, command, now = Date.now()) {
  const start = Date.parse(approval?.from);
  const expires = Date.parse(approval?.until);
  assert.ok(approval?.kind === "versioned-public-catalogue-v1" && approval.action === command &&
    approval.projectRef === project && approval.reader === role && uuid.test(approval.campaign ?? "") &&
    commit.test(approval.commit ?? "") && sha.test(approval.operatorReceiptSha256 ?? "") &&
    start <= now && now < expires && expires - start <= 15 * 60_000 &&
    approval.overlapClear === true && approval.restorePathVerified === true &&
    approval.gateway5xx === 0 && approval.statementTimeouts === 0 && approval.lockTimeouts === 0 &&
    Number.isFinite(approval.diskIoBalance) && approval.diskIoBalance >= 25 && approval.diskIoBalance <= 100 &&
    Date.parse(approval.observedAt) >= start - 300_000 && Date.parse(approval.observedAt) <= now,
  "A current, reviewed versioned capture window is required");
  return expires;
}

function assertRestrictedSource() {
  const url = new URL(process.env.VERDICT_FROZEN_SOURCE_URL ?? "");
  assert.equal(decodeURIComponent(url.username), role, "Versioned capture requires the restricted source login");
}

async function readRestricted(sql, read) {
  return sql.begin("isolation level repeatable read read only", async tx => {
    await tx.unsafe("SET LOCAL lock_timeout='250ms'; SET LOCAL statement_timeout='1500ms';" +
      "SET LOCAL transaction_timeout='4500ms'; SET LOCAL timezone='UTC'").simple();
    const [identity] = await tx`SELECT current_user::text AS name, current_setting('transaction_read_only') AS read_only,
      (SELECT NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)
       FROM pg_roles WHERE rolname=current_user) AS restricted`;
    assert.ok(identity?.name === role && identity.read_only === "on" && identity.restricted === true,
      "Unexpected catalogue capture privileges");
    return read(tx);
  });
}

function requireTime(expires, reserve = restorationReserve) {
  assert.ok(Date.now() + reserve < expires, "Insufficient time for source verification and restoration");
}

function journal(directory, key, approval, lane) {
  return openCampaignJournal(join(directory, lane + ".enc"), key,
    migrationDigest({ project, campaign: approval.campaign, commit: approval.commit, lane }));
}

async function pace(next, observer, expires) {
  await pause(Math.max(0, next - Date.now()));
  requireTime(expires);
  await observer.observe();
  return Date.now() + minimumSpacingMs;
}

async function runPilot(sql, approval, key, directory, metricsKey) {
  requireTime(validateApproval(approval, "pilot"));
  const store = journal(directory, key, approval, "pilot");
  assert.equal(store.load(), null, "The single pilot has already been used");
  store.save({ state: "spent", at: new Date().toISOString() });
  const observer = await hostObserver(metricsKey);
  const before = [await observer.awaitRefresh(), await observer.awaitRefresh(), await observer.awaitRefresh()];
  const expires = validateApproval(approval, "pilot");
  let next = 0;
  const evidence = [];
  for (const census of [true, false]) {
    next = await pace(next, observer, expires);
    const started = performance.now();
    const page = await readRestricted(sql, async tx => ({
      binding: await readCatalogueVersionBinding(tx),
      rows: await readCatalogueVersionPage(tx, "games", { census, limit: 25, pilot: true }),
    }));
    evidence.push({ census, rows: page.rows.length, bytes: Buffer.byteLength(JSON.stringify(page.rows)),
      elapsedMs: Math.round(performance.now() - started), binding: page.binding });
  }
  assert.equal(evidence[0].binding.identitySha256, evidence[1].binding.identitySha256,
    "Pilot source binding moved");
  const after = await observer.awaitRefresh();
  requireTime(expires, 0);
  store.save({ state: "measured", before, after, evidence, publishable: false });
  console.log(JSON.stringify({ state: "versioned-pilot-measured", before, after, evidence }));
}

async function runBaseline(sql, approval, directory, key, metricsKey, lane) {
  requirePilot(directory, key, approval);
  assert.ok(["first", "second"].includes(lane) && Number.isInteger(approval.maxPages) &&
    approval.maxPages > 0 && approval.maxPages <= 24, "Invalid bounded baseline read");
  const store = journal(directory, key, approval, lane);
  const state = store.load() ?? { lane, pages: [], dataset: 0, cursor: null, bytes: 0 };
  assert.equal(state.lane, lane);
  assert.ok(state.dataset < datasets.length || state.cursor === null, "Invalid completed baseline state");
  const observer = await hostObserver(metricsKey);
  await observer.awaitRefresh();
  const expires = validateApproval(approval, "baseline");
  let next = 0;
  for (let i = 0; i < approval.maxPages && state.dataset < datasets.length; i++) {
    next = await pace(next, observer, expires);
    const dataset = datasets[state.dataset];
    const cursor = state.cursor;
    const page = await readRestricted(sql, async tx => {
      await assertCatalogueCaptureVisibility(tx);
      return { dataset, cursor, binding: await readCatalogueVersionBinding(tx),
        rows: await readCatalogueVersionPage(tx, dataset, { cursor }) };
    });
    state.bytes += Buffer.byteLength(JSON.stringify(page));
    assert.ok(state.bytes <= maxBytes, "Baseline evidence byte budget exceeded");
    state.pages.push(page);
    if (page.rows.length < cataloguePageSizes[dataset]) {
      state.dataset++;
      state.cursor = null;
    } else state.cursor = page.rows.at(-1).id;
  }
  await observer.awaitRefresh();
  requireTime(expires, 0);
  store.save(state);
  console.log(JSON.stringify({ lane, pages: state.pages.length, complete: state.dataset === datasets.length }));
}

function requirePilot(directory, key, approval) {
  const pilot = journal(directory, key, approval, "pilot").load();
  assert.ok(pilot?.state === "measured" && pilot.publishable === false &&
    migrationDigest(pilot) === approval.pilotReceiptSha256, "Expected the exact reviewed hosted pilot receipt");
}

async function readClosingLane(sql, lease, state, observer, expires, aliases) {
  const readStartedAt = new Date().toISOString();
  const readId = randomUUID();
  const closing = await withinSnapshot(sql, lease, async tx => {
    await assertCatalogueCaptureVisibility(tx);
    return readCatalogueVersionBinding(tx);
  });
  assert.ok(closing.role === role && closing.restricted === true, "Closing lease used a different source role");
  const data = {};
  let bytes = 0;
  let next = 0;
  for (const dataset of datasets) {
    const baseline = indexCatalogueBaseline(dataset, state.pages.filter(page => page.dataset === dataset), closing);
    const rows = [];
    let cursor = null;
    for (;;) {
      next = await pace(next, observer, expires);
      const tokens = await withinSnapshot(sql, lease, tx => readCatalogueVersionPage(tx, dataset, { cursor, census: true }));
      assertClosingRowBudget(dataset, rows.length + tokens.length);
      const page = await reconstructCataloguePage(dataset, baseline, closing, tokens, async ids => {
        next = await pace(next, observer, expires);
        return withinSnapshot(sql, lease, tx => readCatalogueVersionPage(tx, dataset, { ids }));
      });
      bytes += Buffer.byteLength(JSON.stringify(page));
      assert.ok(bytes <= maxBytes, "Closing evidence byte budget exceeded");
      rows.push(...page);
      if (tokens.length < censusLimit) break;
      cursor = tokens.at(-1).id;
    }
    data[dataset] = rows;
  }
  await pace(next, observer, expires);
  const registry = await withinSnapshot(sql, lease, tx => tx`SELECT slug, game_id
    FROM catalogue_mutation.slug_owner ORDER BY slug LIMIT 20001`);
  assert.ok(registry.length <= 20_000 && Buffer.byteLength(JSON.stringify(registry)) <= 2_000_000,
    "Alias registry exceeded the closing budget");
  const ownership = reconcileFrozenAliases(data.games, registry, aliases);
  const mobile = [...new Map(data.mobile.map(({ game_id, store, is_verified }) =>
    [game_id + "/" + store, { game_id, store, is_verified }])).values()];
  return { closing, registry, readId, readStartedAt, readCompletedAt: new Date().toISOString(),
    data: { ...data, mobile, aliases: ownership.aliases }, retired: ownership.retired };
}

async function closeCatalogue(sql, approval, directory, key, metricsKey, leasePath, aliasPath) {
  requirePilot(directory, key, approval);
  const expires = validateApproval(approval, "close");
  const lease = pinnedFile(leasePath, approval.leaseSha256);
  validateLease(lease);
  assert.equal(lease.commit, approval.commit, "Closing application commit changed");
  const deadline = Math.min(expires, Date.parse(lease.expiresAt));
  requireTime(deadline);
  const aliases = pinnedFile(aliasPath, approval.aliasSha256);
  assert.ok(Array.isArray(aliases) && aliases.length <= 20_000, "Invalid reviewed aliases");
  const inputs = ["first", "second"].map(lane => journal(directory, key, approval, lane).load());
  assert.ok(inputs.every((state, i) => state?.lane === ["first", "second"][i] && state.dataset === datasets.length),
    "Two complete independent baseline journals are required");
  const observer = await hostObserver(metricsKey);
  await observer.awaitRefresh();
  const store = journal(directory, key, approval, "closed");
  assert.equal(store.load(), null, "The closing receipt already exists");
  const first = await readClosingLane(sql, lease, inputs[0], observer, deadline, aliases);
  const second = await readClosingLane(sql, lease, inputs[1], observer, deadline, aliases);
  const content = ({ closing, registry, data, retired }) => ({ closing, registry, data, retired });
  assert.equal(migrationDigest(content(first)), migrationDigest(content(second)), "Independent closing projections differ");
  await observer.awaitRefresh();
  requireTime(deadline, 0);
  const source = ({ readId, readStartedAt, readCompletedAt }) => ({
    commit: lease.commit, freezeReceiptSha256: lease.freezeReceiptSha256, readId, readStartedAt, readCompletedAt,
  });
  const sealedAt = Date.now();
  store.save({ state: "sealed", leaseSha256: approval.leaseSha256, first: source(first), second: source(second),
    closing: first.closing, sealedAt, firstSha256: migrationDigest(first.data), secondSha256: migrationDigest(second.data),
    data: first.data, retired: first.retired });
  writeFileSync(leasePath + ".release", approval.leaseSha256, { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({ state: "versioned-catalogue-sealed", games: first.data.games.length }));
}

export function stageVersionedCatalogue(receipt, approval, lease, freeze) {
  validateLease(lease);
  assert.ok(Number.isSafeInteger(receipt?.sealedAt) && receipt.sealedAt <= Date.now() &&
    receipt.sealedAt < Date.parse(lease.expiresAt), "Invalid capture seal time");
  validateFreezeEvidence(freeze, receipt.sealedAt);
  const verified = verifyFrozenReadbacks(...["first", "second"].map(lane => ({
    schemaVersion: 1, kind: "frozen-public-catalogue", source: receipt[lane], ...receipt.data,
  })));
  assert.ok(lease.commit === freeze.commit && lease.commit === approval.commit &&
    verified.sourceProof.every(proof => proof.commit === lease.commit &&
      proof.freezeReceiptSha256 === lease.freezeReceiptSha256 &&
      Date.parse(proof.readStartedAt) >= Date.parse(freeze.verifiedAt) &&
      Date.parse(proof.readCompletedAt) <= receipt.sealedAt) &&
    /^[1-9][0-9]{0,19}$/.test(receipt.closing?.xmax ?? "") &&
    sha.test(receipt.closing?.identitySha256 ?? ""), "Closing evidence is outside the reviewed source lease");
  const { games, players, mobile } = verified.payload;
  const projection = { schemaVersion: 1, before: receipt.closing.xmax, games, players, mobile };
  const source = { kind: "frozen-projection", projectRef: project, complete: true,
    sealedAt: receipt.sealedAt, controlsSha256: freeze.controlsReceiptSha256,
    projectionSha256: migrationDigest(projection) };
  return { source, projection, verified };
}

function materialize(approval, directory, key, destination, leasePath, freezePath) {
  assert.equal(approval?.action, "close", "Expected the reviewed close authorization");
  const lease = pinnedFile(leasePath, approval.leaseSha256);
  const freeze = pinnedFile(freezePath, lease.freezeReceiptSha256);
  assert.equal(readFileSync(leasePath + ".release", "utf8").trim(), approval.leaseSha256,
    "Expected the closing read to have released its lease");
  const receipt = journal(directory, key, approval, "closed").load();
  assert.ok(receipt?.state === "sealed" && receipt.leaseSha256 === approval.leaseSha256 &&
    migrationDigest(receipt.data) === receipt.firstSha256 && receipt.firstSha256 === receipt.secondSha256,
  "Missing independent sealed source receipt");
  const { projection, source, verified } = stageVersionedCatalogue(receipt, approval, lease, freeze);
  const dbPath = join(destination, "catalogue.sqlite");
  writeFileSync(dbPath, "", { flag: "wx", mode: 0o600 });
  const db = new DatabaseSync(dbPath);
  let d1Receipt;
  try { d1Receipt = buildDirtyD1Artifact(db, projection, source.projectionSha256); }
  finally { db.close(); }
  const outputs = {
    "render-input": { games: projection.games, gameSlugs: projection.games.map(game => game.slug), developerSlugs: catalogueDeveloperSlugs(projection.games) },
    "render-evidence": { source, d1Receipt, projection },
    "identity-review": { aliases: verified.payload.aliases, excluded: verified.payload.denied, seen: verified.payload.seen,
      retired: receipt.retired },
    "closing-proof": { source, reads: verified.sourceProof, sourceDigest: verified.sourceDigest,
      d1Receipt, hostedAccepted: false },
  };
  for (const [name, data] of Object.entries(outputs)) {
    writeFileSync(join(destination, name + ".json"), JSON.stringify(data), { flag: "wx", mode: 0o600 });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [command, approvalPath, approvalHash, directory, arg, aliasPath, freezePath] = process.argv.slice(2);
  assert.ok(["pilot", "baseline", "close", "materialize"].includes(command) && directory,
    "Supply a command, the reviewed approval and hash, and an encrypted journal directory");
  const approval = pinnedFile(approvalPath, approvalHash);
  const key = Buffer.from(process.env.VERDICT_FROZEN_SNAPSHOT_KEY ?? "", "base64");
  assert.equal(key.length, 32, "Supply the protected snapshot key");
  try {
    if (command === "materialize") materialize(approval, directory, key, arg, aliasPath, freezePath);
    else {
      validateApproval(approval, command);
      assertRestrictedSource();
      const metricsKey = process.env.SUPABASE_METRICS_API_KEY;
      assert.ok(metricsKey, "Supply the production host metrics credential");
      const sql = await openSource();
      try {
        await withSnapshotLock(join(directory, "versioned-capture-lock.sqlite"), async () => {
          if (command === "pilot") await runPilot(sql, approval, key, directory, metricsKey);
          if (command === "baseline") await runBaseline(sql, approval, directory, key, metricsKey, arg);
          if (command === "close") await closeCatalogue(sql, approval, directory, key, metricsKey, arg, aliasPath);
        });
      } finally { await sql.end({ timeout: 1 }); }
    }
  } finally { key.fill(0); }
}
