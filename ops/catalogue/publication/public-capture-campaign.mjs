import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { validSourceBinding } from './read-dirty-public-projection.mjs';
import { migrationDigest } from './reconcile-current-data.mjs';

const hash = /^[a-f0-9]{64}$/;
const xid = /^[1-9]\d{0,19}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const minute = 60_000;
export const campaignWindowMs = 20 * minute;
const maxJournalBytes = 96 * 2 ** 20;
const pilotLimits = [25, 25, 50, 50, 100, 100];

export function validateCampaign(approval) {
  const { operation, binding, start, from, until, dailyLimit, rollbackReceiptSha256 } = approval;
  assert.ok(operation === 'paced-public-catalogue-v1' && validSourceBinding(binding) && xid.test(start) &&
    hash.test(rollbackReceiptSha256) && Number.isInteger(dailyLimit) && dailyLimit >= 1 && dailyLimit <= 72 &&
    (approval.accelerationPilot === undefined || approval.accelerationPilot === 'paired-25-50-100-v1') &&
    Date.parse(until) > Date.parse(from) && Date.parse(until) - Date.parse(from) <= 14 * 24 * 60 * minute,
  'Invalid reviewed catalogue campaign');
}

export function validateSinglePagePilot(approval) {
  const { operation, binding, start, from, until, rollbackReceiptSha256, journal, studio } = approval;
  assert.ok(operation === 'paced-public-catalogue-single-page-v1' && validSourceBinding(binding) && xid.test(start) &&
    hash.test(rollbackReceiptSha256) && typeof journal === 'string' && journal.length > 0 &&
    Number.isFinite(studio?.diskIoBalance) && studio.diskIoBalance >= 25 && studio.diskIoBalance <= 100 &&
    Date.parse(studio.observedAt) <= Date.parse(from) && Date.parse(studio.observedAt) >= Date.parse(from) - 5 * minute &&
    Date.parse(until) > Date.parse(from) && Date.parse(until) - Date.parse(from) <= 15 * minute,
  'Invalid reviewed single-page pilot');
}

export function openCampaignJournal(path, key, approvalSha256) {
  assert.ok(Buffer.isBuffer(key) && key.length === 32 && hash.test(approvalSha256), 'Invalid campaign journal key or approval');
  const aad = Buffer.from(`verdict-catalogue-campaign-v1:${approvalSha256}`);
  return {
    load() {
      if (!existsSync(path)) return null;
      const bytes = readFileSync(path);
      assert.ok(bytes.length > 28 && bytes.length <= maxJournalBytes + 28, 'Invalid encrypted journal size');
      const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      cipher.setAAD(aad);
      cipher.setAuthTag(bytes.subarray(12, 28));
      return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]));
    },
    save(value) {
      const plain = Buffer.from(JSON.stringify(value));
      assert.ok(plain.length <= maxJournalBytes, 'Encrypted journal byte budget exceeded');
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(aad);
      const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
      const tmp = `${path}.${nonce.toString('hex')}.tmp`;
      const handle = openSync(tmp, 'wx', 0o600);
      try {
        writeFileSync(handle, Buffer.concat([nonce, cipher.getAuthTag(), encrypted]));
        fsyncSync(handle);
      } finally { closeSync(handle); }
      renameSync(tmp, path);
      if (process.platform !== 'win32') {
        const parent = openSync(dirname(path), 'r');
        try { fsyncSync(parent); } finally { closeSync(parent); }
      }
    },
  };
}

export async function withCampaignLock(path, run) {
  const lock = `${path}.lock`;
  const fd = openSync(lock, 'wx', 0o600);
  try {
    writeFileSync(fd, String(process.pid));
    return await run();
  } finally {
    closeSync(fd);
    unlinkSync(lock);
  }
}

const initialState = start => ({ phase: 'scan', start, cutoff: null, cursor: null, records: {},
  day: null, used: 0, lastRun: 0, notBefore: 0, sourceHead: null, lastFailure: null, failureHistory: [] });

function applyPage(state, page, limit) {
  assert.ok(page.phase === state.phase && page.start === state.start && typeof page.complete === 'boolean' &&
    Array.isArray(page.ids) && page.ids.length <= limit && page.ids.every(id => uuid.test(id)) &&
    new Set(page.ids).size === page.ids.length && Buffer.byteLength(JSON.stringify(page)) <= 2_000_000,
  'Campaign page violates its source or size bound');
  assert.ok(Array.isArray(page.players) && page.players.length <= 2000 &&
    Array.isArray(page.mobile) && page.mobile.length <= 200, 'Campaign dependent observation budget exceeded');
  const touched = new Set(page.ids);
  const visible = new Set(page.games.map(game => game.id));
  assert.ok(visible.size === page.games.length && [...visible].every(id => touched.has(id)) &&
    [...page.players, ...page.mobile].every(row => visible.has(row.game_id)), 'Page contains an unexpected public identity');
  if (page.phase === 'scan') {
    let previous = state.cursor;
    for (const id of page.ids) {
      assert.ok(previous === null || id > previous, 'Scan cursor regressed');
      previous = id;
    }
    assert.equal(page.cursor, previous, 'Scan cursor differs from its last UUID');
  } else {
    assert.ok(xid.test(page.before) && BigInt(page.before) > BigInt(state.start) &&
      (state.cutoff === null || page.before === state.cutoff) &&
      (page.sourceHead === null || page.complete && /^\d{1,19}$/.test(page.sourceHead)), 'Reconciliation fence changed');
    if (!page.complete) assert.notDeepEqual(page.cursor, state.cursor, 'Repair cursor did not advance');
  }
  for (const id of touched) delete state.records[id];
  for (const game of page.games) state.records[game.id] = { game,
    players: page.players.filter(row => row.game_id === game.id), mobile: page.mobile.filter(row => row.game_id === game.id) };
  assert.ok(Object.keys(state.records).length <= 20_000, 'Campaign visible-inventory budget exceeded');
  state.cursor = page.cursor;
  if (page.phase === 'repair') state.cutoff = page.before;
  if (!page.complete) return;
  state.cursor = null;
  state.cutoff = null;
  if (page.phase === 'scan') state.phase = 'repair';
  else {
    state.start = page.before;
    if (page.sourceHead !== null) {
      state.sourceHead = page.sourceHead;
      state.phase = 'awaiting-certification';
    }
  }
}

/** A spent pilot remains spent after a crash or any admission failure. */
export async function runSinglePagePilot({ approval, journal, runRead, now = Date.now }) {
  validateSinglePagePilot(approval);
  const time = now();
  const until = Date.parse(approval.until);
  assert.ok(time >= Date.parse(approval.from) && time + 6 * minute <= until, 'Pilot window is closed or too short');
  assert.equal(journal.load(), null, 'This single-page approval has already been spent');
  journal.save({ state: 'spent', at: new Date(time).toISOString(), publishable: false });
  const state = initialState(approval.start);
  const { page, measurement, telemetry } = await runRead({
    phase: 'scan', start: state.start, cutoff: null, cursor: null, sourceBinding: approval.binding, limit: 25,
  }, until);
  assert.ok(now() <= until && page?.ids?.length === 25 && Number.isFinite(measurement?.transactionRoundTripMs) &&
    measurement.transactionRoundTripMs >= 0 && measurement.transactionRoundTripMs < 5000,
  'Pilot needs a full 25-UUID page and timely verification');
  applyPage(state, page, 25);
  const receipt = { state: 'checkpointed', at: new Date(now()).toISOString(), ids: page.ids.length,
    visible: page.games.length, bytes: Buffer.byteLength(JSON.stringify(page)), ...measurement, telemetry,
    publishable: false };
  journal.save({ ...receipt, page });
  return receipt;
}

/** Owner authorization covers the campaign. Debit the daily budget before the first network sample. */
export async function runCampaignPage({ approval, journal, runRead, now = Date.now, windowEndsAt }) {
  validateCampaign(approval);
  const time = now();
  const state = journal.load() ?? initialState(approval.start);
  assert.ok(time >= state.lastRun, 'Local clock moved behind the durable checkpoint');
  if (['awaiting-certification', 'halted'].includes(state.phase)) return { outcome: state.phase };
  if (time < Date.parse(approval.from) || time + 6 * minute > Math.min(Date.parse(approval.until), windowEndsAt)) {
    return { outcome: 'outside-window' };
  }
  const day = new Date(time).toISOString().slice(0, 10);
  if (state.day !== day) { state.day = day; state.used = 0; }
  if (state.used >= approval.dailyLimit) return { outcome: 'daily-limit', resumeAt: Date.parse(day) + 24 * 60 * minute };
  if (time < state.notBefore) return { outcome: 'cooldown', resumeAt: state.notBefore };
  const pilot = approval.accelerationPilot !== undefined;
  const pilotAttempts = state.pilotAttempts ?? 0;
  const pilotReceipts = state.pilotReceipts ?? [];
  if (pilot && pilotAttempts !== pilotReceipts.length) return { outcome: 'pilot-stopped' };
  if (pilot && pilotAttempts === pilotLimits.length) return { outcome: 'pilot-complete', pilotReceipts };
  if (pilot && state.phase !== 'scan') return { outcome: 'pilot-stopped' };
  const limit = pilot ? pilotLimits[pilotAttempts] : 25;
  if (pilot) state.pilotAttempts = pilotAttempts + 1;
  state.used++;
  state.lastRun = time;
  state.notBefore = time + 10 * minute;
  journal.save(state);
  let page;
  let telemetry;
  let measurement;
  try {
    ({ page, telemetry, measurement } = await runRead({ phase: state.phase, start: state.start, cutoff: state.cutoff,
      cursor: state.cursor, sourceBinding: approval.binding, limit }, windowEndsAt));
    if (pilot) assert.ok(page?.ids?.length === limit && Number.isFinite(measurement?.transactionRoundTripMs) &&
      measurement.transactionRoundTripMs >= 0 && measurement.transactionRoundTripMs < 5000,
    'Pilot needs a full page and measured transaction within the existing deadline');
  } catch (error) {
    state.lastFailure = { reason: error.message, counter: error.counter ?? null,
      measured: error.measured ?? null, limit: error.limit ?? null };
    if (pilot) state.lastFailure.sqlState = error.code ?? null;
    state.failureHistory.push({ at: new Date(now()).toISOString(), ...state.lastFailure });
    state.notBefore = now() + 10 * minute;
    if (error.code === 'P0001' || /authority or cutoff changed/.test(error.message)) state.phase = 'halted';
    journal.save(state);
    if (state.phase === 'halted') throw error;
    return { outcome: pilot ? 'pilot-stopped' : 'deferred', resumeAt: state.notBefore, failure: state.lastFailure };
  }
  if (page) {
    try { applyPage(state, page, limit); }
    catch (error) {
      const prior = journal.load();
      journal.save({ ...prior, phase: 'halted', lastFailure: { reason: error.message } });
      throw error;
    }
  }
  if (pilot) {
    state.pilotReceipts = [...pilotReceipts, { limit, at: new Date(now()).toISOString(),
      responseBytes: Buffer.byteLength(JSON.stringify(page)), observationRows: page.players.length,
      verifiedStoreRows: page.mobile.length, transactionRoundTripMs: measurement.transactionRoundTripMs, telemetry }];
  }
  state.lastFailure = null;
  state.notBefore = now() + minute;
  journal.save(state);
  return { outcome: state.phase === 'awaiting-certification' ? state.phase : page ? 'checkpointed' : 'no-settled-prefix',
    phase: state.phase, before: state.start, usedToday: state.used, resumeAt: state.notBefore, telemetry,
    ...(pilot && { pilotReceipt: state.pilotReceipts.at(-1) }) };
}

export function reopenCampaign(journal) {
  const state = journal.load();
  assert.equal(state?.phase, 'awaiting-certification', 'Only a closed candidate can resume reconciliation');
  journal.save({ ...state, phase: 'repair', sourceHead: null });
}

export function assembleCampaignProjection(state) {
  assert.ok(state?.phase === 'awaiting-certification' && /^\d{1,19}$/.test(state.sourceHead), 'Campaign reconciliation is incomplete');
  const records = Object.values(state.records).sort((a, b) => a.game.id.localeCompare(b.game.id));
  assert.ok(records.length > 0 && new Set(records.map(record => record.game.slug)).size === records.length,
    'Catalogue inventory is empty or has ambiguous slugs');
  const projection = { schemaVersion: 1, before: state.start, games: records.map(record => record.game),
    players: records.flatMap(record => record.players), mobile: records.flatMap(record => record.mobile) };
  return { projection, projectionDigest: migrationDigest(projection), sourceHead: state.sourceHead, publishable: false };
}
