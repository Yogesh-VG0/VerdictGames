import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { migrationDigest } from '../../ops/catalogue/publication/reconcile-current-data.mjs';
import { fetchSteamReviews } from '../../src/lib/external/steam-reviews-api.mjs';
import { computeProviderVerdict, getVerdictLabel, validSteamReviewCounts } from '../../src/lib/utils/scoring.ts';
import { isLegacySharedSteamListing } from '../../src/lib/utils/steam-identity.mjs';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const slug = /^[a-z0-9-]{1,100}$/;
const batchLimit = 12;
const day = 86_400_000;
const formula = 'verdict-v2-steam-wilson-half-up';
export const steamCorrectionEvidenceLifetime = 2 * day;
const normalize = value => typeof value === 'string' ? value.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '') : '';

function matchesSteamIdentity(row, official) {
  if (official.steam_appid !== row.steam_app_id || official.type !== 'game' || !Array.isArray(official.developers)) {
    return false;
  }
  const name = normalize(official.name);
  const developers = official.developers.map(normalize);
  const title = normalize(row.title);
  const developer = normalize(row.developer);
  if (name === title && developers.includes(developer)) return true;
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

async function readSteamIdentity(appId) {
  const url = new URL('https://store.steampowered.com/api/appdetails');
  url.search = new URLSearchParams({ appids: String(appId), cc: 'us', l: 'english' });
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('Steam identity unavailable');
  const item = (await response.json())[appId];
  return item?.success === true ? item.data : null;
}

export async function prepareSteamScoreCorrections(rows, { readIdentity = readSteamIdentity,
  readReviews = appId => fetchSteamReviews(appId, { languages: ['all'], limit: 1 }), clock = Date.now } = {}) {
  assert.ok(Array.isArray(rows) && rows.length >= 1 && rows.length <= batchLimit &&
    new Set(rows.map(row => row.id)).size === rows.length, 'Supply one to twelve distinct authoritative games');
  const results = [];
  for (const row of rows) {
    const { id, slug: canonicalSlug, steam_app_id: appId } = row;
    assert.ok(uuid.test(id ?? '') && slug.test(canonicalSlug ?? '') &&
      row.is_adult === false &&
      validSteamReviewCounts(row.steam_positive_count, Math.min(row.steam_total_count, row.review_count)) &&
      row.steam_total_count !== row.review_count, 'Source row does not belong to the Steam discrepancy queue');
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
    results.push({
      ...target, status: 'prepared', sourceRowSha256: migrationDigest(row),
      observation: { provider: 'steam', positive, negative: summary.total_negative, total, observedAt: new Date(observedAt).toISOString(), formula,
        provenance: { languages: 'all', purchaseType: 1,
          identitySha256: migrationDigest({ appId, title: official.name, developers: official.developers }),
          summarySha256: migrationDigest(summary) } },
      proposed: proposedSteamScores(row, positive, total, observedAt),
    });
  }
  return results;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [input, output] = process.argv.slice(2);
  assert.ok(input && output, 'Supply the protected source JSON file and an unused output path');
  const rows = JSON.parse(readFileSync(input, 'utf8').trim());
  const results = await prepareSteamScoreCorrections(rows);
  writeFileSync(output, JSON.stringify({ schema: 1, results }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  const counts = {};
  for (const { status } of results) counts[status] = (counts[status] ?? 0) + 1;
  console.log(JSON.stringify(counts));
}
