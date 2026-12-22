import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { migrationDigest } from '../../ops/catalogue/publication/reconcile-current-data.mjs';
import { fetchSteamReviews } from '../../src/lib/external/steam-reviews-api.mjs';
import { computeProviderVerdict, getVerdictLabel, validSteamReviewCounts } from '../../src/lib/utils/scoring.ts';
import { reviewedStoreDevelopers } from '../../src/lib/utils/reviewed-game-metadata.mjs';
import { isLegacySharedSteamListing } from '../../src/lib/utils/steam-identity.mjs';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9-]{1,100}$/;
const batchLimit = 12;
const day = 86_400_000;
const formula = 'verdict-v2-steam-wilson-half-up';
export const steamCorrectionEvidenceLifetime = 2 * day;
const normalize = value => typeof value === 'string' ? value.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '') : '';

// Steam appdetails, US English, checked December 20, 2026. Only the
// listed game and exact storefront name may resolve a legal suffix.
// Keep the original developer on the game and in the source digest.
const reviewedCompanyNames = [
  ["chaos-reborn", 319050, "Snapshot Games", "Snapshot Games Inc."],
  ["blaster-master-zero-3", 1588380, "Inti Creates", "INTI CREATES CO., LTD."],
  ["ride-2", 477770, "Milestone", "Milestone S.r.l."],
  ["shadows-of-the-damned-hella-remastered", 2535440, "Grasshopper Manufacture", "GRASSHOPPER MANUFACTURE INC."],
  ["brick-force", 335330, "Exe Games", "Exe Games Inc."],
  ["trover-saves-the-universe", 1051200, "Squanch Games", "Squanch Games, Inc."],
  ["brothers-a-tale-of-two-sons-remake", 2153350, "Avantgarden", "Avantgarden SRL"],
  ["warborn", 918950, "Raredrop Games", "Raredrop Games Ltd"],
  ["ninja-gaiden-2-black", 3287520, "KOEI TECMO GAMES CO", "KOEI TECMO GAMES CO., LTD."],
  ["capcom-fighting-collection-2", 2400430, "Capcom", "CAPCOM Co., Ltd."],
  ["monster-hunter-wilds", 2246340, "Capcom", "CAPCOM Co., Ltd."],
  ["swords-and-magic-path-of-conquest", 4254300, "ShadowMoon Wolf Game Tech", "ShadowMoon Wolf Game Tech Ltd"],
  ["megaton-musashi-w-wired", 2450450, "level5", "LEVEL5 Inc."],
];

// The store lists the publisher for this collection and two companies for
// Monster Loves You! Keep the catalogue's specific studio and co-creator hubs.
// US Steam appdetails and matching sole game_sources owner, 2026-12-23.
// These exceptions qualify a review denominator only. Console credits,
// release dates and the catalogue title are not replaced by Steam PC data.
const reviewedAppCredits = [
  ["00d22195-eb2e-4449-b3ab-9d5a5f15304b", "assassins-creed-origins", 582160, "Assassin's Creed Origins", "Ubisoft", ["Ubisoft Montreal"], "Assassin's Creed® Origins"],
  ["01eec4e0-f16c-4e0c-bc84-0d98702d1a0a", "fall-guys-ultimate-knockout", 1097150, "Fall Guys: Ultimate Knockout", "Mediatonic", ["Mediatonic"], "Fall Guys"],
  ["00f3ba70-4ae5-4794-9c4b-b19ac9efe08f", "lost-planet-extreme-condition", 6510, "Lost Planet: Extreme Condition", "Capcom", ["CAPCOM Co., Ltd."], "Lost Planet™: Extreme Condition"],
  ["01fef245-3fbc-4c32-a9e7-dbeaf7feb6f4", "middle-earth-shadow-of-mordor", 241930, "Middle-earth: Shadow of Mordor", "Feral Interactive", ["Monolith Productions"], "Middle-earth™: Shadow of Mordor™"],
  ["01d9f3ae-1628-4a88-9b63-5f9d0d9586bc", "skate", 3354750, "skate.", "Electronic Arts Vancouver", ["Full Circle"], "skate."],
  ["0219a164-63eb-4192-b733-577840df3f35", "sky-force-anniversary", 355050, "Sky Force Anniversary", "Crunching Koalas", ["Infinite Dreams"], "Sky Force Anniversary"],
  ["0464b8b4-304b-4534-80e2-b2c40d535d54", "star-wars-jedi-knight-jedi-academy", 6020, "Star Wars Jedi Knight: Jedi Academy", "Aspyr Media", ["Raven Software"], "STAR WARS™ Jedi Knight - Jedi Academy™"],
  ["0072d618-6610-491f-9a75-85ee9ee6c174", "the-coma-recut", 600090, "The Coma: Recut", "Digerati Distribution", ["Dvora Studio Co., Ltd."], "The Coma: Recut"],
];
export const reviewedRetryIds = Object.freeze(reviewedAppCredits.map(([id])=>id));
const reviewedCredits = [
  ...reviewedAppCredits,
  ['4e101686-0892-4775-97f1-5b1608bf5ab7','monster-loves-you',226740,'Monster Loves You!',
    'Radial Games',['Radial Games Corp','Dejobaan Games, LLC']],
  ['7f1a292a-7c7f-4293-9727-5cabd8cd770a','castlevania-anniversary-collection',1018010,
    'Castlevania Anniversary Collection','Konami Digital Entertainment',['KONAMI']],
];

function matchesSteamIdentity(row, official) {
  if (official.steam_appid !== row.steam_app_id || official.type !== 'game' || !Array.isArray(official.developers)) {
    return false;
  }
  const name = normalize(official.name);
  const developers = official.developers.map(normalize);
  const title = normalize(row.title);
  const developer = normalize(row.developer);
  const reviewed = reviewedCredits.find(([id]) => id === row.id);
  if (reviewed) {
    const [,slug,app,edition,legacy,credits,storeName=edition] = reviewed;
    return row.slug === slug && row.steam_app_id === app && row.title === edition && official.name === storeName &&
      row.developer === legacy && official.developers.length === credits.length &&
      credits.every((credit,i) => official.developers[i] === credit);
  }
  if (name === title && developers.includes(developer)) return true;
  // A reviewed publisher-to-studio correction must still agree with the
  // current listing. Preserve the original row in the source digest.
  if (typeof official.name === 'string' && row.title.toLowerCase() === official.name.toLowerCase() &&
      official.developers.length === 1 &&
      reviewedStoreDevelopers.some(([id, slug, app, legacy, studio]) =>
        row.id === id && row.slug === slug && row.steam_app_id === app &&
        row.developer === legacy && official.developers[0] === studio)) return true;
  if (typeof official.name === 'string' && row.title.toLowerCase() === official.name.toLowerCase() && official.developers.length === 1 &&
      reviewedCompanyNames.some(([slug, app, stored, studio]) => row.slug === slug &&
        row.steam_app_id === app && row.developer === stored && official.developers[0] === studio)) return true;
  // Steam's AppID 3540 storefront includes a trademark and PopCap's legal suffix.
  return row.slug === 'peggle-nights' && row.steam_app_id === 3540 &&
    title === 'pegglenights' && developer === 'popcapgames' &&
    name === 'peggletmnights' && developers.includes('popcapgamesinc');
}

function proposedSteamScores(row, positive, total, observedAt) {
  const { verdictScore, communityScore, criticScore, criticSourceCount, confidence } = computeProviderVerdict({
    steamPositiveCount: positive, steamTotalCount: total, rawgRating: null, rawgCount: null,
    igdbRating: row.igdb_rating, metacritic: row.rawg_metacritic,
  });
  return { steam_positive_count: positive, steam_total_count: total, review_count: total,
    user_score: Math.round(100 * positive / total), score_source: 'steam', confidence,
    community_score: communityScore, critic_score: criticScore, critic_source_count: criticSourceCount,
    score: verdictScore, verdict_score: verdictScore,
    verdict_label: getVerdictLabel(verdictScore, confidence, false,
      observedAt - Date.parse(row.release_date) < 14 * day && total < 20) };
}

/** Recheck the exact queue projection while holding its catalogue row lock. */
export function verifyPreparedSteamCorrection(source, prepared, now = Date.now()) {
  const sample = prepared?.observation;
  const observed = Date.parse(sample?.observedAt ?? '');
  assert.ok(prepared?.status === 'prepared' && source && source.is_adult === false &&
    typeof source.source_revision === 'string' && source.source_revision.length > 0 &&
    prepared.id === source.id && prepared.canonicalSlug === source.slug && prepared.appId === source.steam_app_id &&
    source.app_owner_count === 1 && !isLegacySharedSteamListing(source.slug, source.steam_app_id) &&
    source.manual_score == null && !source.is_provisional && Date.parse(source.release_date) <= observed &&
    migrationDigest(source) === prepared.sourceRowSha256 &&
    observed <= now && now - observed < steamCorrectionEvidenceLifetime &&
    sample.provider === 'steam' && sample.formula === formula &&
    sample.provenance?.languages === 'all' && sample.provenance.purchaseType === 1 &&
    /^[a-f0-9]{64}$/.test(sample.provenance.identitySha256 ?? '') &&
    /^[a-f0-9]{64}$/.test(sample.provenance.summarySha256 ?? '') &&
    validSteamReviewCounts(sample.positive, sample.total) && sample.negative === sample.total - sample.positive,
  'Prepared Steam evidence is stale, conflicted or from another scoring scope');
  const fields = proposedSteamScores(source, sample.positive, sample.total, observed);
  assert.equal(migrationDigest(prepared.proposed), migrationDigest(fields), 'Prepared Steam score components differ');
  return fields;
}

async function readSteamIdentity(appId, fetcher = fetch) {
  const url = new URL('https://store.steampowered.com/api/appdetails');
  url.search = new URLSearchParams({ appids: String(appId), cc: 'us', l: 'english' });
  const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('Steam identity unavailable');
  const item = (await response.json())[appId];
  return item?.success === true ? item.data : null;
}

export async function prepareSteamScoreCorrections(rows, options) {
  return inspectSteamCounts(rows, options, false);
}

// Local agreement does not prove freshness. Keep a separate, read-only
// result type that cannot be consumed as an approved correction.
export async function auditAlignedSteamCounts(rows, options) {
  return inspectSteamCounts(rows, options, true);
}

async function inspectSteamCounts(rows, { readIdentity = readSteamIdentity,
  readReviews = appId => fetchSteamReviews(appId, { languages: ['all'], limit: 1 }), clock = Date.now } = {}, audit) {
  assert.ok(Array.isArray(rows) && rows.length >= 1 && rows.length <= batchLimit &&
    new Set(rows.map(row => row.id)).size === rows.length, 'Supply one to twelve distinct authoritative games');
  const results = [];
  for (const row of rows) {
    const { id, slug: canonicalSlug, steam_app_id: appId } = row;
    assert.ok(uuid.test(id ?? '') && slug.test(canonicalSlug ?? '') &&
      row.is_adult === false &&
      validSteamReviewCounts(row.steam_positive_count, Math.min(row.steam_total_count, row.review_count)) &&
      (row.steam_total_count === row.review_count) === audit,
      audit ? 'Expected matching local Steam counts' : 'Source row does not belong to the Steam discrepancy queue');
    const target = { id, canonicalSlug, appId };
    if (!Number.isSafeInteger(appId) || appId < 1 || isLegacySharedSteamListing(canonicalSlug, appId) ||
        rows.some(other => other !== row && other.steam_app_id === appId) ||
        !normalize(row.title) || !normalize(row.developer) || row.app_owner_count !== 1) {
      results.push({ ...target, status: 'identity-conflicted' });
      continue;
    }
    const date = Date.parse(row.release_date ?? '');
    if (row.manual_score != null || row.is_provisional || !Number.isFinite(date) || date > clock()) {
      results.push({ ...target, status: 'insufficient-evidence' });
      continue;
    }
    let official, response;
    try {
      official = await readIdentity(appId);
      if (!official) {
        results.push({ ...target, status: 'unavailable' });
        continue;
      }
      if (!matchesSteamIdentity(row, official)) {
        results.push({ ...target, status: 'identity-conflicted' });
        continue;
      }
      if (official.release_date?.coming_soon !== false) {
        results.push({ ...target, status: 'insufficient-evidence' });
        continue;
      }
      response = await readReviews(appId);
    } catch (error) {
      results.push({ ...target, status: error.steamReviewReason === 'zero_summary_without_reviews' ?
        'insufficient-evidence' : 'unavailable' });
      continue;
    }
    const summary = response?.query_summary;
    const positive = summary?.total_positive;
    const total = summary?.total_reviews;
    if (!validSteamReviewCounts(positive, total) || summary.total_negative !== total - positive) {
      results.push({ ...target, status: 'insufficient-evidence' });
      continue;
    }
    const observedAt = clock();
    const status = audit ? (row.steam_total_count === total && row.steam_positive_count === positive
      ? 'counts-current' : 'counts-stale') : 'prepared';
    results.push({
      ...target, status, sourceRowSha256: migrationDigest(row),
      observation: { provider: 'steam', positive, negative: summary.total_negative, total, observedAt: new Date(observedAt).toISOString(), formula,
        provenance: { languages: 'all', purchaseType: 1,
          identitySha256: migrationDigest({ appId, title: official.name, developers: official.developers }),
          summarySha256: migrationDigest(summary) } },
      proposed: proposedSteamScores(row, positive, total, observedAt),
    });
  }
  return results;
}

export async function resumeSteamScorePreparation(rows, checkpoint, { save, fetcher = fetch, clock = Date.now,
  delay = () => pause(700), requestLimit = 48 } = {}) {
  assert.ok(Array.isArray(rows) && rows.length > 0 && rows.length <= 128 &&
    new Set(rows.map(row => row.id)).size === rows.length &&
    rows.every(row => typeof row.source_revision === 'string' && row.source_revision.length > 0),
  'A resumable cohort needs up to 128 exact current authoritative rows');
  assert.ok(Number.isInteger(requestLimit) && requestLimit >= 2 && requestLimit <= 48 && typeof save === 'function',
    'Invalid Steam preparation budget');
  const cohortSha256 = migrationDigest(rows);
  const journal = checkpoint ?? { schema: 2, cohortSha256, results: [] };
  assert.ok(journal.schema === 2 && journal.cohortSha256 === cohortSha256 &&
    Array.isArray(journal.results) && journal.results.length <= rows.length &&
    journal.results.every((item, index) => item.id === rows[index].id && item.canonicalSlug === rows[index].slug &&
      item.appId === rows[index].steam_app_id), 'Steam preparation journal differs from the exact source cohort');
  for (let index = 0; index < journal.results.length; index++) {
    const result = journal.results[index];
    if (result.status === 'prepared') verifyPreparedSteamCorrection(rows[index], result, clock());
  }
  let attempts = 0;
  let stopped = false;
  const fetchOne = async (...args) => {
    attempts++;
    await delay();
    try {
      const response = await fetcher(...args);
      stopped ||= response.status === 429 || response.status >= 500;
      return response;
    } catch (error) {
      stopped = true;
      throw error;
    }
  };
  for (const row of rows.slice(journal.results.length)) {
    if (stopped || requestLimit - attempts < 2) break;
    const [result] = await prepareSteamScoreCorrections([row], {
      readIdentity: id => readSteamIdentity(id, fetchOne),
      readReviews: id => fetchSteamReviews(id, { languages: ['all'], limit: 1 }, fetchOne),
      clock,
    });
    // An outage is a pause, not a terminal disposition for the current identity.
    if (stopped) break;
    if (result.status === 'prepared') verifyPreparedSteamCorrection(row, result, clock());
    journal.results.push(result);
    await save(journal);
  }
  return { journal, attempts, providerDeferred: stopped };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [input, output, mode] = process.argv.slice(2);
  assert.ok(input && output, 'Supply the protected source JSON file and its private output path');
  const rows = JSON.parse(readFileSync(input, 'utf8').trim());
  assert.ok(mode === undefined || mode === '--resume', 'Unknown Steam preparation mode');
  if (mode === '--resume') {
    const { DatabaseSync } = await import('node:sqlite');
    const lock = new DatabaseSync(output + '.lock.sqlite');
    try {
      lock.exec('BEGIN EXCLUSIVE');
      let checkpoint;
      try { checkpoint = JSON.parse(readFileSync(output, 'utf8')); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      const { journal, attempts, providerDeferred } = await resumeSteamScorePreparation(rows, checkpoint, {
        save: data => {
          const next = output + '.' + randomUUID() + '.next';
          writeFileSync(next, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
          renameSync(next, output);
        },
      });
      const counts = {};
      for (const { status } of journal.results) counts[status] = (counts[status] ?? 0) + 1;
      console.log(JSON.stringify({ recorded: journal.results.length, remaining: rows.length - journal.results.length, attempts,
        providerDeferred, dispositions: counts }));
    } finally { lock.close(); }
  } else {
    const results = await prepareSteamScoreCorrections(rows);
    writeFileSync(output, JSON.stringify({ schema: 1, results }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    const counts = {};
    for (const { status } of results) counts[status] = (counts[status] ?? 0) + 1;
    console.log(JSON.stringify(counts));
  }
}
