import { editionCandidate, reviewIgdb, savedMatch, independentObservations } from '../../src/lib/external/igdb-edition.mjs';
import { playtimeBatch } from './playtime-observations.mjs';
import { normalizePlatform } from '../../src/lib/utils/platform.ts';
import { importMetadata } from '../../src/lib/external/import-metadata.mjs';
import { canonicalProviderTitle, normalizeMixedTitle } from '../../src/lib/utils/provider-title.mjs';
import { ratingObservation, saveRatingObservation } from './rating-observations.mjs';
import { admissionFailure, confirmedIgdb, preserveRefreshEvidence } from '../../src/lib/external/catalogue-observation.mjs';
import { steamListingIds, steamOffer } from "../../src/lib/external/steam-listing.mjs";
/**
 * VERDICT.GAMES — Portable Ingest Pipeline
 *
 * Self-contained game ingestion that runs as a standalone process with direct
 * DB access. No Vercel API calls needed.
 *
 * Exports:
 *   ingestGameDirect(sql, query, options) — ingest a single game
 *   reEnrichBatch(sql, options)           — find stale games + re-ingest
 *   slugify(text)                         — URL-safe slug
 */

import { recordMaintenanceAttempt } from './maintenance-due.mjs';
import { observedSteamPlayers } from './steam-player-batch.mjs';
import { withVerifiedEditorialModes } from '../../src/lib/utils/editorial-eligibility.mjs';
import { admittedRotation } from './maintenance-provider-budget.mjs';
import { selectRotationWindow, replacedRotationRows, deferReplacedRows, rotationGallery, fullRotationGallery, completeRefreshEvidence, collectRotationEvidence, rotationRejectionCounts, finishRefresh, preserveCompactFields, supplementalCohort, supplementalEvidence } from './rotation-budget.mjs';
import { refreshAdmission, interleaveRefresh, deepRotationCandidates } from './enrichment-capacity.mjs';
import { DEFAULT_ATTEMPTS, rawgFetchJson } from "./rawg-client.mjs";
import { isInfrastructureDbError } from "./scheduler-logger.mjs";
import { fetchSteamReviews } from "../../src/lib/external/steam-reviews-api.mjs";
import { chooseEnrichedHeader } from './artwork-quality.mjs';
import { matchedStoredGallery, preferExistingCover, reviewedHeroArtwork, selectLandscapeArtwork, steamLibraryHeroAsset, verifiedSteamLibraryHero } from '../../src/lib/utils/artwork-policy.mjs';
import { hasConflictingIgdbIdentity } from '../../src/lib/utils/reviewed-game-metadata.mjs';
import { isLegacySharedSteamListing } from '../../src/lib/utils/steam-identity.mjs';
import { isReviewedSoftware } from '../../src/lib/utils/public-safety.mjs';
import { refreshIgdbCatalogue } from './igdb-fallback.mjs';
import { catalogueDrawbacks, editionKey } from '../../src/lib/external/catalogue-credits.mjs';
import {steamRefreshPriority} from './steam-refresh-priority.mjs';
import {bindRotationLease, ownedRotationCandidate} from './vercel-rotation-source.mjs';
import { runCatalogueWrite } from './guarded-catalogue-write.mjs';
import { hltbPlaytimeFields, selectHltbPlaytime } from "../../src/lib/external/hltb-playtime.mjs";
import { ingestionVerdict, getVerdictLabel, normalizedScore, validSteamReviewCounts } from '../../src/lib/utils/scoring.ts';
export { observedScoreSource } from '../../src/lib/utils/scoring.ts';

// ══════════════════════════════════════════════════
// Configuration
// ══════════════════════════════════════════════════
const STEAM_STORE_BASE = "https://store.steampowered.com/api";
const STEAM_API_BASE = "https://api.steampowered.com";
const IGDB_BASE = "https://api.igdb.com/v4";
const TWITCH_TOKEN_URL = "https://id.twitch.tv/oauth2/token";
const WIKI_BASE = "https://en.wikipedia.org/api/rest_v1";

// ══════════════════════════════════════════════════
// Media Validation & Cover Image Strategy
// ══════════════════════════════════════════════════
// GLOBAL COVER PRIORITY ORDER:
//   1. IGDB cover (most reliable, high-quality)
//   2. RAWG background_image (good fallback)
//   3. Steam validated cover (last resort, unreliable)
//   4. Keep existing trusted media or leave empty for repair
// ══════════════════════════════════════════════════

/** Media source priority ranking (lower = better) */
const MEDIA_SOURCE_PRIORITY = { igdb: 1, steam: 2, rawg: 3, unknown: 99 };

/**
 * Check if new media source is better than existing.
 * Returns true if newSource should replace existingSource.
 */
function isMediaUpgrade(existingSource, newSource) {
  const existingPriority = MEDIA_SOURCE_PRIORITY[existingSource] ?? 99;
  const newPriority = MEDIA_SOURCE_PRIORITY[newSource] ?? 99;
  return newPriority < existingPriority;
}

/**
 * Fetch Steam cover via GetItems API (reliable fallback).
 * Returns { coverUrl, headerUrl } or null if not found.
 * Uses IStoreBrowseService/GetItems/v1 which returns proper asset paths.
 */
async function fetchSteamCoverViaGetItems(steamAppId) {
  if (!steamAppId) return null;
  try {
    const inputJson = JSON.stringify({
      ids: [{ appid: steamAppId }],
      context: { country_code: "US" },
      data_request: { include_assets: true }
    });
    const url = `https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=${encodeURIComponent(inputJson)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const data = await res.json();
    const item = data?.response?.store_items?.[0];
    if (!item?.assets) return null;
    
    const { asset_url_format, library_capsule_2x, header } = item.assets;
    if (!asset_url_format || !library_capsule_2x) return null;
    
    // Build full URL: https://shared.akamai.steamstatic.com/store_item_assets/{asset_url_format with FILENAME replaced}
    const baseUrl = "https://shared.akamai.steamstatic.com/store_item_assets";
    const coverUrl = `${baseUrl}/${asset_url_format.replace("${FILENAME}", library_capsule_2x)}`;
    const headerUrl = header ? `${baseUrl}/${asset_url_format.replace("${FILENAME}", header)}` : null;
    
    return { coverUrl, headerUrl, libraryHeroUrl: steamLibraryHeroAsset(item, steamAppId) };
  } catch {
    return null;
  }
}

/**
 * Validate a Steam library cover URL via HEAD request.
 * First tries the standard CDN URL, then falls back to GetItems API.
 * Returns { url, source: 'steam' } if valid, null if not.
 */
async function validateAndGetSteamCover(steamAppId) {
  if (!steamAppId) return null;
  
  // Try standard CDN URL first (faster if it exists)
  const cdnUrl = `https://cdn.akamai.steamstatic.com/steam/apps/${steamAppId}/library_600x900_2x.jpg`;
  try {
    const res = await fetch(cdnUrl, { method: "HEAD", signal: AbortSignal.timeout(5000) });
    if (res.ok) {
      return { coverUrl: cdnUrl, headerUrl: null, source: "steam-cdn" };
    }
  } catch { /* continue to fallback */ }
  
  // Fallback: Use GetItems API for games with non-standard asset paths
  const getItemsResult = await fetchSteamCoverViaGetItems(steamAppId);
  if (getItemsResult?.coverUrl) {
    return { ...getItemsResult, source: "steam-api" };
  }
  
  return null;
}

// ══════════════════════════════════════════════════
// Slug & Scoring Utilities
// ══════════════════════════════════════════════════
export function slugify(text) {
  return text.toString().toLowerCase().trim()
    .replace(/\s+/g, "-").replace(/&/g, "-and-")
    .replace(/[^\w-]+/g, "").replace(/--+/g, "-")
    .replace(/^-+/, "").replace(/-+$/, "");
}

// ══════════════════════════════════════════════════
// RAWG API
// ══════════════════════════════════════════════════
async function searchRawg(query) {
  return rawgFetchJson("/games", {
    params: { search: query, page: 1, page_size: 10, search_precise: true },
  });
}
async function getRawgGame(id) {
  return rawgFetchJson(`/games/${id}`);
}
async function getRawgScreenshots(id) {
  const data = await rawgFetchJson(`/games/${id}/screenshots`, {
    params: { page_size: 10 },
  });
  if (!Array.isArray(data?.results) || !data.results.every(s=>typeof s?.image==='string' && s.image.startsWith('https://media.rawg.io/')))
    throw Error('Invalid RAWG gallery response');
  return data.results;
}
async function getRawgStoreLinks(id, strict) {
  try {
    const data = await rawgFetchJson(`/games/${id}/stores`);
    if (!Array.isArray(data?.results) || !data.results.every(s=>s && (s.game_id == null || s.game_id === id)))
      throw Error('Invalid RAWG store response');
    return data.results;
  } catch (error) {
    if (strict) throw error;
    return [];
  }
}
function extractPlayStoreUrl(stores, links) {
  if (links?.length) { const pl = links.find(s => s.store_id === 8); if (pl?.url) return pl.url; }
  if (!stores) return null; const ps = stores.find(s => s.store?.slug === "google-play" || s.store?.name?.toLowerCase().includes("google play"));
  return ps?.url ?? null;
}
function mapPlatforms(platforms) {
  return [...new Set((platforms ?? []).map(({platform}) =>
    normalizePlatform(platform?.name ?? '') ?? normalizePlatform(platform?.slug?.replace(/-/g,' ') ?? '')
  ).filter(Boolean))];
}

// ══════════════════════════════════════════════════
// Steam API
// ══════════════════════════════════════════════════
async function getSteamReviews(appId) {
  try { return (await fetchSteamReviews(appId, { languages: ['all'], limit: 1 })).query_summary; }
  catch { return null; }
}
async function getSteamDetails(appId) {
  try { const r = await fetch(`${STEAM_STORE_BASE}/appdetails?appids=${appId}&cc=us&l=english`, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) return null; const d = await r.json(); const e = d[String(appId)]; return e?.success && e.data?.steam_appid === appId ? e.data : null; } catch { return null; }
}
async function getSteamPlayers(appId) {
  try { const r = await fetch(`${STEAM_API_BASE}/ISteamUserStats/GetNumberOfCurrentPlayers/v1/?appid=${appId}`, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) return null; return observedSteamPlayers(await r.json()); } catch { return null; }
}


// ══════════════════════════════════════════════════
// IGDB API
// ══════════════════════════════════════════════════
let _igdbToken = null;
async function igdbToken() {
  const cid = process.env.TWITCH_CLIENT_ID, cs = process.env.TWITCH_CLIENT_SECRET;
  if (!cid || !cs) return null;
  if (_igdbToken && Date.now() < _igdbToken.exp - 300000) return _igdbToken.tok;
  try { const r = await fetch(TWITCH_TOKEN_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: cid, client_secret: cs, grant_type: "client_credentials" }),signal:AbortSignal.timeout(5000) });
    if (!r.ok) return null; const d = await r.json(); _igdbToken = { tok: d.access_token, exp: Date.now() + d.expires_in * 1000 }; return _igdbToken.tok;
  } catch { return null; }
}
async function igdbQ(endpoint, body) {
  const tok = await igdbToken(); if (!tok) return null;
  try { const r = await fetch(`${IGDB_BASE}/${endpoint}`, { method: "POST",
    headers: { "Client-ID": process.env.TWITCH_CLIENT_ID, Authorization: `Bearer ${tok}`, "Content-Type": "text/plain" },
    body, signal: AbortSignal.timeout(15000) }); if (!r.ok) return null; return r.json(); } catch { return null; }
}
function igdbConfigured() { return !!(process.env.TWITCH_CLIENT_ID && process.env.TWITCH_CLIENT_SECRET); }
export async function discoverIgdbDirect(sql, options) {
  if(!igdbConfigured()) throw new Error('Independent IGDB discovery is not configured');
  return refreshIgdbCatalogue(sql,igdbQ,options);
}
export { igdbQ as queryIgdbDirect };
function esc(s) { return s.replace(/"/g, '\\"'); }
function igdbImg(id, sz = "cover_big") { return `https://images.igdb.com/igdb/image/upload/t_${sz}/${id}.jpg`; }

const TRAILER_KW = ["official trailer","launch trailer","announcement trailer","reveal trailer","gameplay trailer","cinematic trailer","trailer","official"];
function pickTrailer(vids, name) {
  if (!vids?.length) return null;
  const gw = name.toLowerCase().replace(/[^a-z0-9\s]/g, "").split(/\s+/);
  let bs = -1, bv = null;
  for (const v of vids) { const vn = (v.name ?? "").toLowerCase(); let s = 0;
    for (let i = 0; i < TRAILER_KW.length; i++) if (vn.includes(TRAILER_KW[i])) { s += (TRAILER_KW.length - i) * 10; break; }
    s += gw.filter(w => w.length > 2 && vn.includes(w)).length * 5;
    if (s > bs) { bs = s; bv = v; } }
  if (bs <= 0) return vids.length === 1 ? vids[0] : null; return bv;
}
const IGDB_WEB = { OFFICIAL: 1, WIKIPEDIA: 3, REDDIT: 14 };

const igdbDetailFields = 'name,slug,version_parent,alternative_names.name,summary,storyline,aggregated_rating,aggregated_rating_count,rating,rating_count,total_rating,total_rating_count,first_release_date,game_status.status,release_dates.date,release_dates.date_format.format,release_dates.status.name,url,cover.image_id,screenshots.image_id,screenshots.width,screenshots.height,artworks.image_id,artworks.width,artworks.height,artworks.alpha_channel,artworks.animated,artworks.image_type.name,genres.name,themes.name,platforms.name,platforms.abbreviation,ports.name,ports.game_type,ports.platforms.name,involved_companies.company.name,involved_companies.developer,involved_companies.publisher,videos.video_id,videos.name,websites.url,websites.category,similar_games.name,similar_games.slug,similar_games.cover.image_id,game_modes.name,player_perspectives.name';
async function findIgdb(title, year) {
  const q = `search "${esc(title)}"; fields name,slug,game_type,version_parent,alternative_names.name,summary,storyline,aggregated_rating,rating,total_rating,first_release_date,url,cover.image_id,screenshots.image_id,screenshots.width,screenshots.height,artworks.image_id,artworks.width,artworks.height,artworks.alpha_channel,artworks.animated,artworks.image_type.name,genres.name,platforms.name,videos.video_id,videos.name,websites.url,websites.category; where game_type = (0,8,9,10); limit 10;`;
  const res = (await igdbQ("games", q))?.filter(game=>editionCandidate(title,year,game)); if (!res?.length) return null;
  const nt = editionKey(title); let bm = res[0], bs = -Infinity;
  for (const g of res) { let s = 0; const gn = editionKey(g.name);
    if (gn === nt) s += 100; else if (gn.includes(nt) || nt.includes(gn)) s += 50;
    if (year && g.first_release_date) { const gy = new Date(g.first_release_date * 1000).getFullYear();
      if (gy === year) s += 80; else if (Math.abs(gy - year) === 1) s += 30; else if (Math.abs(gy - year) > 5) s -= 40; }
    if (g.cover?.image_id) s += 10; if (g.screenshots?.length) s += 5;
    if (s > bs) { bs = s; bm = g; } }
  // Follow-up full query for properly expanded nested fields
  const full = await igdbQ("games", `where id = ${bm.id}; fields game_type,${igdbDetailFields}; limit 1;`);
  const match = full?.[0] ?? bm;
  return match.id===bm.id && editionCandidate(title,year,match) ? match : null;
}
function igdbEnrich(g) {
  let tUrl = null, tThumb = null;
  if (g.videos?.length) { const bv = pickTrailer(g.videos, g.name);
    if (bv) { tUrl = `https://www.youtube.com/watch?v=${bv.video_id}`; tThumb = `https://img.youtube.com/vi/${bv.video_id}/hqdefault.jpg`; } }
  let wikiUrl = null, webUrl = null, redditUrl = null;
  for (const s of g.websites ?? []) { if (s.category === IGDB_WEB.WIKIPEDIA) wikiUrl = s.url; else if (s.category === IGDB_WEB.OFFICIAL) webUrl = s.url; else if (s.category === IGDB_WEB.REDDIT) redditUrl = s.url; }
  return { igdbId: g.id, igdbUrl: g.url ?? null, igdbRating: g.aggregated_rating ? Math.round(g.aggregated_rating) : null,
    igdbSummary: g.storyline || g.summary || null, trailerUrl: tUrl, trailerThumbnail: tThumb,
    wikipediaUrl: wikiUrl, websiteUrl: webUrl, redditUrl: redditUrl,
    coverUrl: g.cover?.image_id ? igdbImg(g.cover.image_id, "cover_big_2x") : null,
    screenshots: (g.screenshots ?? []).slice(0, 6).map(s => igdbImg(s.image_id, "screenshot_big")) };
}

// ══════════════════════════════════════════════════
// Wikipedia API
// ══════════════════════════════════════════════════
const ANTI_KW = ["operating system","software","kernel","mit","research","university","programming language","framework","library","algorithm","protocol","file system","database","compiler","browser","application software"];
const GAME_KW = ["video game","gameplay","player","release","console","playstation","xbox","nintendo","steam","pc game","developed by","published by"];
function validGameWiki(a, gt) {
  const t = (a.title + " " + a.extract).toLowerCase(); const gn = gt.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (ANTI_KW.some(k => t.includes(k))) return false; if (!GAME_KW.some(k => t.includes(k))) return false;
  const tn = a.title.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (a.title.toLowerCase().includes("(operating system)") || a.title.toLowerCase().includes("(os)")) return false;
  if (gn.length >= 4 && !tn.includes(gn) && !gn.includes(tn.slice(0, 6))) return false; return true;
}
async function wikiSummary(title) {
  try { const r = await fetch(`${WIKI_BASE}/page/summary/${encodeURIComponent(title.replace(/ /g, "_"))}`,
    { headers: { "User-Agent": "VerdictGames/1.0 (https://verdict.games)" }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) return null; const d = await r.json(); return d.type === "disambiguation" ? null : d; } catch { return null; }
}
async function findWiki(gt) {
  for (const v of [`${gt} (video game)`, gt, `${gt} (game)`]) {
    const s = await wikiSummary(v);
    if (s?.extract && validGameWiki(s, gt)) { let ex = s.extract;
      if (ex.length > 1200) { const c = ex.substring(0, 1200); const lp = c.lastIndexOf("."); ex = lp > 400 ? c.substring(0, lp + 1) : c.trimEnd() + "..."; }
      return { excerpt: ex, url: s.content_urls.desktop.page }; } } return null;
}

// ══════════════════════════════════════════════════
// HLTB API
// ══════════════════════════════════════════════════
async function fetchHLTB(gt) {
  try { const r = await fetch("https://howlongtobeat.com/api/search", { method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "verdict.games/1.0", Referer: "https://howlongtobeat.com" },
    body: JSON.stringify({ searchType: "games", searchTerms: gt.split(" "), searchPage: 1, size: 5,
      searchOptions: { games: { userId: 0, platform: "", sortCategory: "popular", rangeCategory: "main", rangeTime: { min: null, max: null },
        gameplay: { perspective: "", flow: "", genre: "" }, rangeYear: { min: "", max: "" }, modifier: "" },
        users: { sortCategory: "postcount" }, filter: "", sort: 0, randomizer: 0 } }),
    signal: AbortSignal.timeout(10000) });
    if (!r.ok) return null;
    const payload = await r.json();
    return selectHltbPlaytime(gt, payload?.data);
  } catch { return null; }
}

// ══════════════════════════════════════════════════
// Ingest Helpers
// ══════════════════════════════════════════════════
function stripHtml(h) { return h.replace(/<[^>]*>/g, "").trim(); }

function buildDesc(rawg, igdb, wiki) {
  if (wiki?.excerpt?.length > 80) return wiki.excerpt;
  const is = igdb?.summary || igdb?.storyline || "";
  if (is.length > 80) { if (is.length > 1200) { const c = is.substring(0, 1200); const lp = c.lastIndexOf("."); return lp > 400 ? c.substring(0, lp + 1) : c.trimEnd() + "..."; } return is; }
  const rd = rawg.description_raw || stripHtml(rawg.description || ""); if (!rd) return "";
  if (rd.length > 1200) { const c = rd.substring(0, 1200); const lp = c.lastIndexOf("."); return lp > 400 ? c.substring(0, lp + 1) : c.trimEnd() + "..."; }
  return rd;
}

function genSummary(title, score) {
  return score > 0
    ? `Verdict ${score}/100, based on the available rating evidence. Provider ratings and review confidence are shown separately.`
    : `${title} is awaiting enough rating evidence for a verdict.`;
}

function genPros(game, sr, igdb, players) {
  const pros = [];
  if (sr) { const pct = Math.round((sr.total_positive / sr.total_reviews) * 100);
    if (pct >= 90) { const t = sr.total_reviews; const cs = t >= 1000 ? `${(t/1000).toFixed(t>=10000?0:1)}K` : String(t);
      pros.push(`${sr.review_score_desc} on Steam (${pct}% positive from ${cs} reviews)`);
    } else if (pct >= 75) pros.push(`${sr.review_score_desc} Steam reviews (${pct}% positive)`); }
  if (players > 5000) pros.push(`Active community with ${players.toLocaleString()} concurrent players`);
  else if (players > 500) pros.push(`Healthy player count of ${players.toLocaleString()} concurrent`);
  if (normalizedScore(igdb?.aggregated_rating) >= 80) pros.push(`Critically acclaimed (${Math.round(igdb.aggregated_rating)}/100 critic average)`);
  if (pros.length < 2 && game.rating >= 4 && game.rating <= 5 && Number.isSafeInteger(game.ratings_count) && game.ratings_count > 0)
    pros.push(`Rated ${game.rating}/5 from ${game.ratings_count.toLocaleString()} RAWG ratings`);
  return pros.slice(0, 4);
}

const BLOCKED = new Set(["grand-theft-aito-vi"]);

// A leased Vercel refresh can replace provider observations only. Keep
// release status/date, editorial content, identities and artwork together
// for separately reviewed changes, even when an existing field is empty.
const ROTATION_OBSERVATIONS = new Set([
  'platforms', 'score', 'verdict_label', 'review_count', 'steam_positive_count',
  'steam_total_count', 'community_score', 'critic_score', 'critic_source_count',
  'confidence', 'verdict_score', 'user_score', 'steam_rating_label', 'score_source',
  'price_current', 'price_currency', 'is_free', 'monetization',
  'igdb_rating', 'igdb_summary', 'wikipedia_url', 'wikipedia_excerpt',
  'metacritic_url', 'website_url', 'reddit_url', 'rawg_metacritic', 'rawg_rating',
  'hltb_main', 'hltb_extras', 'hltb_completionist', 'hltb_last_fetched',
  'last_enriched_at', 'enrichment_sources',
]);

// The normal ownership check can accept a stored ID alone. For a protected
// gallery, also corroborate the edition independently of that stored ID.
function verifiedStoredGallery(existing, evidence, { rawg, igdb, stored } = {}) {
  if (existing.unique_igdb !== true || !Array.isArray(stored) || stored.length !== 6 ||
      rawg?.id !== existing.rawg_id || !Number.isSafeInteger(igdb?.game_type) || igdb.game_type<0 ||
      (igdb.game_type!==0 && !savedMatch(existing.title,igdb)) ||
      evidence.galleryId !== existing.igdb_id || !fullRotationGallery(igdb, existing.igdb_id) ||
      !matchedStoredGallery(igdb, rawg, existing.steam_app_id)) return null;
  return igdb.screenshots.slice(0,6).every((shot,index) =>
    stored[index] === igdbImg(shot.image_id, 'screenshot_big')) ? igdb.id : null;
}

export function vercelObservationPatch(patch, existing, evidence, gallery) {
  for (const key of ['rawg_id', 'igdb_id', 'steam_app_id']) {
    if (patch[key] !== existing[key] || (key !== 'steam_app_id' && !(existing[key] > 0)))
      throw Error('Vercel provider identity changed during refresh');
  }
  if (!Number.isFinite(Date.parse(patch.last_enriched_at)) ||
      !Array.isArray(patch.enrichment_sources) ||
      gallery?.held === true || !['rawg','igdb'].every(source => patch.enrichment_sources.includes(source)) ||
      !['steam','igdb','metacritic','rawg'].includes(patch.score_source) ||
      !Object.hasOwn(patch, 'verdict_score'))
    throw Error('Incomplete Vercel provider observations');
  // This verifies the already stored sequence only. A different or partial
  // gallery remains due, and screenshots never enter the update payload.
  return {
    upd: Object.fromEntries(Object.entries(patch).filter(([key]) => ROTATION_OBSERVATIONS.has(key))),
    evidence: { galleryId:verifiedStoredGallery(existing, evidence, gallery),
      listingId:existing.steam_app_id === evidence.listingId ? evidence.listingId : null },
    updateHeader:false,
  };
}

// ══════════════════════════════════════════════════
// Main Ingest Function (Direct DB)
// ══════════════════════════════════════════════════
/**
 * Ingest a game by title, using direct DB access.
 * @param {import('postgres').Sql} sql - postgres connection
 * @param {string} query - game title to search
 * @param {object} [options]
 * @param {boolean} [options.forceRefresh] - re-enrich even if exists
 * @param {string} [options.expectedGameId]
 * @param {number} [options.expectedSteamAppId]
 * @param {number} [options.expectedRawgId]
 * @param {string}  [options.expectedSlug] - hint for best-match selection
 * @param {(title: string) => string | null} [options.rejectResolvedTitle] - optional final identity check before enrichment or writes
 * @returns {Promise<{success:boolean, deferCode?:string, gameId:string|null, slug:string|null, title:string|null, rawgId:number|null, message:string, alreadyExisted:boolean}>}
 */
export async function ingestGameDirect(sql, query, options = {}) {
  const { forceRefresh = false, expectedSlug, expectedGameId, expectedSteamAppId, expectedRawgId,
    rejectResolvedTitle } = options;
  const rejected = (game, alreadyExisted) => {
    const reason = rejectResolvedTitle?.(game.name);
    return reason ? { success: false, deferCode: 'title-rejected', gameId: null, slug: null, title: game.name, rawgId: game.id,
      message: `Rejected matched title "${game.name}" (${reason})`, alreadyExisted } : null;
  };
  const fullRotation = Boolean(admittedRotation && options.rotationEvidence instanceof Map && !options.rotating);
  const [target] = expectedGameId ? await sql`SELECT id, slug, release_status, title, release_date::text, tags, steam_total_count, is_free, monetization, header_image, igdb_id,
    rawg_id, steam_app_id, is_featured_manual, is_trending_manual, manual_score, platforms, developer, publisher, genres, updated_at::text AS input_revision,
    CASE WHEN ${fullRotation} AND g.igdb_id>0 THEN NOT EXISTS (
      SELECT 1 FROM public.games sibling WHERE sibling.igdb_id=g.igdb_id AND sibling.id<>g.id
    ) ELSE false END AS unique_igdb
    FROM public.games g WHERE g.id = ${expectedGameId}` : [];
  const vercelRefresh = Boolean(process.env.VERDICT_VERCEL_HOME_CHUNK || process.env.CATALOGUE_VERCEL_ROTATION);
  if (vercelRefresh && (!options.lease || !expectedGameId || !target ||
      !fullRotation || !admittedRotation?.fullOnly))
    throw Error('Vercel rotation requires an existing leased identity');
  if (expectedGameId && !target) return { success: false, deferCode: 'missing-target', message: "Expected catalogue game is missing" };
  if (options.rotationEvidence instanceof Map && Object.hasOwn(options,'queuedIgdbId') &&
      (Number(target?.igdb_id)!==Number(options.queuedIgdbId) ||
       (options.rotating && !(Number.isSafeInteger(Number(target?.rawg_id)) && Number(target.rawg_id)>0)))) {
    return {success:false,deferCode:'identity-changed',message:'Rotation identity changed before refresh'};
  }
  const editionHeld = options.rotationRejected?.get(Number(target?.igdb_id))==='edition';
  // Reject missing batch evidence before spending a RAWG request.
  if (vercelRefresh && (![target.rawg_id,target.igdb_id].every(id=>Number.isSafeInteger(Number(id)) && Number(id)>0) ||
      (!editionHeld && options.rotationEvidence.get(Number(target.igdb_id))?.id !== Number(target.igdb_id)))) {
    const rejection = options.rotationRejected?.get(Number(target.igdb_id));
    const deferCode = rejection === 'edition' ? 'igdb-edition-review' : rejection === 'absent' ? 'igdb-absent' : rejection === 'nonbase' ? 'igdb-nonbase'
      : rejection === 'unknown' ? 'igdb-unknown-type' : 'invalid-mapping';
    return {success:false,deferCode,message:'Mapped provider identity unavailable: '+(rejection ?? 'invalid mapping')};
  }
  const verifiedId = Number(target?.rawg_id ?? expectedRawgId);
  const rawgDetail = verifiedId > 0 && Number.isSafeInteger(verifiedId) ? await getRawgGame(verifiedId) : null;
  if (verifiedId > 0 && rawgDetail?.id !== verifiedId) {
    return { success: false, deferCode: 'rawg-mismatch', message: "RAWG detail did not match the stored identity" };
  }

  // ── 1. Search RAWG ──
  const search = rawgDetail ? { results: [rawgDetail] } : await searchRawg(query);
  if (!search.results?.length) return { success: false, deferCode: 'rawg-absent', gameId: null, slug: null, title: null, rawgId: null, message: `No RAWG results for "${query}".`, alreadyExisted: false };

  // ── 2. Pick best match ──
  const norm = s => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const tok = s => s.toLowerCase().replace(/[^a-z0-9\s]/g, "").split(/\s+/).filter(Boolean);
  const trailingNum = s => { const m = s.toLowerCase().replace(/[^a-z0-9-]/g, "").match(/[-]?(vi{0,3}|iv|ix|[0-9]+)$/); return m ? m[1] : null; };
  const overlap = (qt, rt) => { const rs = new Set(tok(rt)); return qt.length ? qt.filter(t => rs.has(t)).length / qt.length : 0; };
  const qn = norm(query), qt = tok(query), en = expectedSlug ? norm(expectedSlug) : qn;
  const eNum = expectedSlug ? trailingNum(expectedSlug) : trailingNum(query);

  const sc = r => {
    let s = (r.released ? 1 : 0) + (r.rating ? 1 : 0) + Math.min((r.ratings_count ?? 0) / 5000, 3);
    const rs = norm(r.slug ?? r.name), rn = norm(r.name);
    if (rs === en) s += 100; else if (rn === en) s += 90;
    else if (rn.startsWith(en) || en.startsWith(rn)) s += 60;
    else s += Math.round(overlap(qt, r.name) * 50);
    if (eNum) { const rNum = trailingNum(r.slug ?? r.name); if (rNum !== eNum) s -= 200; }
    return s;
  };
  const best = search.results.reduce((b, c) => sc(c) > sc(b) ? c : b, search.results[0]);
  if (!rawgDetail && sc(best) < 30) return { success: false, deferCode: 'rawg-uncertain', gameId: null, slug: null, title: best?.name ?? null, rawgId: best?.id ?? null, message: `No confident match for "${query}".`, alreadyExisted: false };

  const slug = slugify(normalizeMixedTitle(best.name));
  if (BLOCKED.has(slug) || isReviewedSoftware({ name: best.name, id: best.id, slug })) return { success: false, deferCode: 'excluded-title', gameId: null, slug: null, title: best.name, rawgId: best.id, message: `"${slug}" is blocklisted.`, alreadyExisted: false };

  // ── 3. Check existence ──
  if (target) {
    if (!rawgDetail && (slug !== target.slug || norm(best.name) !== qn)) {
      return { success: false, deferCode: 'unmapped-mismatch', message: "Unmapped game requires an exact title and canonical slug" };
    }
    const [conflict] = await sql`
      SELECT 1 FROM public.game_sources WHERE source_name = 'rawg'
        AND source_game_id = ${String(best.id)} AND game_id <> ${target.id}
      UNION ALL
      SELECT 1 FROM public.games WHERE id <> ${target.id} AND
        (rawg_id = ${best.id} OR igdb_id = ${target.igdb_id ?? null} OR steam_app_id = ${target.steam_app_id ?? null})
      LIMIT 1`;
    if (conflict) return { success: false, deferCode: 'ownership-conflict', message: "Provider identity already belongs to another game" };
  }
  const matches = target ? [target] : await sql`SELECT id, slug, release_status, title, release_date::text, tags, steam_total_count, is_free, monetization, header_image, igdb_id, rawg_id, steam_app_id, is_featured_manual, is_trending_manual, manual_score, platforms, developer, publisher, genres, updated_at::text AS input_revision
    FROM games WHERE slug = ${slug} OR rawg_id = ${best.id} LIMIT 2`;
  const [existing] = matches;
  if (matches.length > 1 || (existing?.rawg_id != null && Number(existing.rawg_id) !== best.id)) {
    return { success: false, deferCode: 'rawg-mismatch', message: "Catalogue slug and RAWG identity conflict" };
  }
  if (existing && !forceRefresh && expectedSteamAppId && existing.steam_app_id !== expectedSteamAppId) {
    return { success: false, deferCode: 'steam-mismatch', message: "Existing catalogue entry does not confirm the expected Steam app" };
  }
  if (existing && !forceRefresh) return rejected(best, true) ??
    { success: true, gameId: existing.id, slug: existing.slug, title: best.name, rawgId: best.id, message: "Already exists.", alreadyExisted: true };

  if (existing?.manual_score != null) return { success: false, deferCode: 'manual-score', message: 'Manual score retained. Automatic refresh deferred.' };

  // ── 4. Fetch full details ──
  const rotation = admittedRotation && options.rotationEvidence instanceof Map && target;
  const mappedId = Number(target?.igdb_id);
  // Skip supplemental RAWG requests on exact detail rotation. Preserve
  // stored media and links. Priority and unlinked games use full lookups.
  const compact = rotation && rawgDetail && options.rotating;
  if (rotation && mappedId > 0 && !editionHeld && !options.rotationEvidence.has(mappedId)) {
    return {success:false,deferCode:'igdb-unavailable',message:'Mapped IGDB identity unavailable'};
  }
  // Do not spend the fallback request before we know whether the batched
  // gallery belongs to this edition. Keep store links and their identity
  // checks independent of gallery completeness.
  const pendingGallery = Boolean(rotation && target.unique_igdb && rawgDetail && !compact && mappedId > 0);
  const [fullGame, initialScreenshots, storeLinks] = await Promise.all([
    rawgDetail ?? getRawgGame(best.id), compact || pendingGallery || vercelRefresh ? [] : getRawgScreenshots(best.id), compact ? [] : getRawgStoreLinks(best.id, forceRefresh),
  ]);

  // ── 5. Enrich from multiple sources ──
  if (fullGame?.id !== best.id) return { success: false, deferCode: 'rawg-mismatch', message: "RAWG detail identity mismatch" };
  const rejectedIdentity = rejected(fullGame, Boolean(existing));
  if (rejectedIdentity) return rejectedIdentity;
  const steamIds = steamListingIds(fullGame.stores, storeLinks);
  if (steamIds.size > 1) return { success: false, deferCode: 'steam-multiple', message: "Conflicting Steam store listings" };
  const [linkedSteamId = null] = steamIds;
  if (expectedSteamAppId && Number(linkedSteamId) !== expectedSteamAppId) {
    return { success: false, deferCode: 'steam-mismatch', message: "RAWG did not confirm the expected Steam app" };
  }
  if (existing?.steam_app_id && linkedSteamId && Number(existing.steam_app_id) !== Number(linkedSteamId)) {
    return { success: false, deferCode: 'steam-mismatch', message: "Steam association conflicts with the stored identity" };
  }
  if (vercelRefresh && linkedSteamId && !existing?.steam_app_id)
    return { success: false, deferCode: 'steam-claim-required', message: 'New Steam claim requires separate identity review' };
  const steamAppId = existing?.steam_app_id ?? linkedSteamId;
  if (isLegacySharedSteamListing(existing?.slug ?? slug, steamAppId ?? existing?.steam_app_id)) {
    return { success: false, deferCode: 'steam-shared', message: 'Steam lists this app under another catalogue identity.' };
  }
  // A newly linked app must not borrow another edition's reviews or activity.
  if (steamAppId && !existing?.steam_app_id) {
    const [owner] = await sql`
      SELECT 1 FROM public.games WHERE steam_app_id = ${steamAppId}
      UNION ALL
      SELECT 1 FROM public.game_sources WHERE source_name = 'steam' AND source_game_id = ${String(steamAppId)}
        AND game_id IS DISTINCT FROM ${existing?.id ?? null}::uuid
      LIMIT 1`;
    if (owner) return { success: false, deferCode: 'ownership-conflict', message: "Steam app already belongs to another catalogue identity" };
  }
  const playStoreUrl = extractPlayStoreUrl(fullGame.stores, storeLinks);
  const releaseYear = fullGame.released ? new Date(fullGame.released).getFullYear() : undefined;
  const sources = ["rawg"];

  const [steamRev, steamDet, steamPl, candidateIgdbData, wikiData, hltbData] = await Promise.all([
    steamAppId ? getSteamReviews(steamAppId) : null,
    steamAppId ? getSteamDetails(steamAppId) : null,
    steamAppId && !existing ? getSteamPlayers(steamAppId) : null,
    rotation && mappedId > 0 ? options.rotationEvidence.get(mappedId) : igdbConfigured() ? findIgdb(fullGame.name, releaseYear).catch(e => { console.warn("[ingest] IGDB failed:", e.message); return null; }) : null,
    rotation ? null : findWiki(fullGame.name).catch(() => null),
    rotation ? null : fetchHLTB(fullGame.name).catch(() => null),
  ]);
  const rejection = admissionFailure(fullGame, steamAppId, steamDet);
  if (rejection) return { success: false, deferCode: !steamDet && rejection === 'Steam did not confirm a standalone game with this AppID.'
    ? 'steam-detail-unavailable' : 'admission-rejected',
    gameId: null, slug: null, alreadyExisted: Boolean(existing), message: rejection };
  const held = editionHeld || reviewIgdb(existing?.igdb_id,existing?.title ?? fullGame.name,candidateIgdbData);
  const igdbData = held || hasConflictingIgdbIdentity(steamAppId, candidateIgdbData?.id, fullGame.id)
    ? null : confirmedIgdb(existing, fullGame, steamAppId, candidateIgdbData);

  // ── Process Steam ──
  if ((rotation || options.lease) && !completeRefreshEvidence({
    rawg:fullGame, mappedId:held ? null : mappedId, igdb:igdbData, appId:steamAppId, reviews:steamRev,
    previousTotal:existing?.steam_total_count,
  })) {
    const deferCode = !fullGame.name?.trim() || !fullGame.slug ? 'rawg-incomplete' :
      !held && mappedId > 0 && igdbData?.id !== mappedId ? 'igdb-unconfirmed' :
      steamRev ? 'steam-counts-invalid' : 'steam-reviews-unavailable';
    return {success:false,deferCode,message:'Required provider evidence incomplete'};
  }
  if (vercelRefresh && held) {
    // The guarded game writer journals only a complete provider pass. Keep
    // verified partial observations in the job receipt without a game-row
    // content write, a full-clock advance, or a synthetic journal seal.
    return {success:false,deferCode:'igdb-edition-review',igdbReview:'igdb-edition-review',
      message:'IGDB held; recorded independent provider observations only',
      partialProviderObservations:{
        rawg:{id:fullGame.id,
          rating:Number.isFinite(fullGame.rating)&&fullGame.rating>=0&&fullGame.rating<=5?fullGame.rating:null,
          metacritic:Number.isInteger(fullGame.metacritic)&&fullGame.metacritic>=0&&fullGame.metacritic<=100?fullGame.metacritic:null},
        steam:steamAppId ? {id:steamAppId,positive:steamRev.total_positive,total:steamRev.total_reviews} : null,
        observedAt:new Date().toISOString(),
      }};
  }
  const sScore = steamRev && validSteamReviewCounts(steamRev.total_positive, steamRev.total_reviews)
    ? Math.round(steamRev.total_positive * 100 / steamRev.total_reviews) : null;
  if (sScore != null) sources.push("steam");
  const curPlayers = steamPl ?? null;
  const allTags = [...(fullGame.tags ?? []).map(t => t.name.toLowerCase()), ...(fullGame.genres ?? []).map(g => g.name.toLowerCase())];
  const hasFreeTag = allTags.some(t => ["free-to-play","free to play","f2p"].includes(t));

  // Storefront amounts only. Compare third-party offers on user request.
  const offer = steamOffer(steamAppId, steamDet, hasFreeTag);
  const isFree = offer?.isFree ?? null;

  // ── Process IGDB ──
  let ie = null;
  if (igdbData) { ie = igdbEnrich(igdbData); sources.push("igdb"); }
  if (hltbData) sources.push("hltb");

  // ── Wikipedia ──
  let wikiUrl = ie?.wikipediaUrl ?? null, wikiExcerpt = null;
  if (wikiData) { wikiExcerpt = wikiData.excerpt; wikiUrl = wikiData.url; sources.push("wikipedia"); }

  // ── Compute scores ──
  const verdict = ingestionVerdict(steamRev, existing?.steam_total_count, {
    rawgRating: fullGame.rating ?? null, rawgCount: fullGame.ratings_count ?? null,
    igdbRating: ie?.igdbRating ?? null, metacritic: fullGame.metacritic ?? null,
  });
  if (!verdict) return { success:false, deferCode:'no-measured-score', gameId:null, slug:null, alreadyExisted:Boolean(existing),
    message:'No measured score source. Deferred pending provider evidence.' };
  const { communityScore: commScore, criticScore: critScore, criticSourceCount: critN,
    reviewCount: revCount, confidence: conf, verdictScore: finalScore, scoreSource: scoreSrc,
    steamPositiveCount: sPos, steamTotalCount: sTot } = verdict;
  const artworkSteamId = existing?.steam_app_id != null && existing.steam_app_id !== steamAppId ? null : steamAppId;
  const artworkIgdb = igdbData;
  const { fields: verifiedRelease, observed, knownFull: knownFullRelease, metadata:{platforms,genres,developer:dev,publisher:pub}, receipt:metadataReceipt } =
    importMetadata(existing,fullGame,steamAppId,steamDet,igdbData,mapPlatforms(fullGame.platforms));
  const relDate = verifiedRelease.release_date;
  const isUpcoming = relDate ? new Date(relDate) > new Date() : false;
  const isJustRel = relDate ? (Date.now() - new Date(relDate).getTime()) < 14 * 86400000 && revCount < 20 : false;
  const vl = getVerdictLabel(finalScore, conf, isUpcoming, isJustRel);

  // ── Build record ──
  const { screenshots, reusedGallery } = pendingGallery && !vercelRefresh
    ? await rotationGallery(igdbData, mappedId, () => getRawgScreenshots(best.id))
    : { screenshots: initialScreenshots, reusedGallery: false };
  const ssUrls = screenshots.map(s => s.image);
  const tags = withVerifiedEditorialModes((fullGame.tags ?? []).slice(0, 12).map(t => t.name), igdbData?.game_modes);
  // ══════════════════════════════════════════════════
  // COVER IMAGE SELECTION — NEW PRIORITY ORDER:
  //   1. IGDB cover (most reliable, high-quality)
  //   2. RAWG background_image (good fallback)
  //   3. Steam validated cover (last resort, unreliable)
  //   4. Keep existing trusted media or leave empty
  // ══════════════════════════════════════════════════
  const igdbCover = ie?.coverUrl ?? null;
  const igdbSS = ie?.screenshots ?? [];
  const rawgCover = fullGame.background_image || "";
  
  let cover = "";
  let mediaSource = null;
  let coverDebug = "";
  let listedSteamHero = null;
  
  // Priority 1: IGDB cover (preferred)
  if (igdbCover && artworkIgdb) {
    cover = igdbCover;
    mediaSource = "igdb";
    coverDebug = "[cover] Using IGDB cover (priority 1)";
  }
  // Prefer a verified Steam portrait before the landscape fallback.
  else if (steamAppId && !vercelRefresh) {
    const steamResult = await validateAndGetSteamCover(steamAppId);
    listedSteamHero = steamResult?.libraryHeroUrl ?? null;
    if (steamResult?.coverUrl) {
      cover = steamResult.coverUrl;
      mediaSource = "steam";
      coverDebug = `[cover] Using Steam cover via ${steamResult.source} (priority 3 - fallback)`;
    } else {
      coverDebug = "[cover] Steam validation failed, no cover available";
    }
  }
  // No cover found
  else {
    coverDebug = "[cover] No cover sources available";
  }
  
  if (!cover && rawgCover) { cover = rawgCover; mediaSource = 'rawg'; }
  // Log cover source for debugging (can be disabled in production)
  if (process.env.DEBUG_MEDIA) console.log(`  ${fullGame.name}: ${coverDebug}`);
  
  const artworkRawg = fullGame.id === best.id && (existing?.rawg_id == null || existing.rawg_id === fullGame.id) ? fullGame : null;
  const artwork = {
    igdb: artworkIgdb, rawg: artworkRawg, rawgScreenshots: artworkRawg ? ssUrls : [],
    steam: steamDet, steamAppId: artworkSteamId, steamHeroUrl: listedSteamHero, existing: existing?.header_image, cover,
    reviewed: reviewedHeroArtwork({ slug: existing?.slug ?? slug, igdbId: existing?.igdb_id ?? artworkIgdb?.id, rawgId: artworkRawg?.id, steamAppId: artworkSteamId }),
  };
  // The scoped writer cannot store artwork or advance the gallery cursor.
  const wantsHero = existing?.is_featured_manual || (finalScore >= 80 && ((curPlayers ?? 0) >= 2000 || (critN >= 2 && revCount >= 1000)));
  const steamHeroUrl = !vercelRefresh && wantsHero ? await verifiedSteamLibraryHero(artwork) : null;
  const artworkSources = { ...artwork, steamHeroUrl: steamHeroUrl || listedSteamHero };
  const selectedHeader = selectLandscapeArtwork(artworkSources);
  const header = !vercelRefresh && forceRefresh && existing
    ? await chooseEnrichedHeader({
      existing: existing.header_image,
      selected: selectedHeader,
      preferred: selectLandscapeArtwork({ ...artworkSources, existing: undefined }),
      cover, reviewed: artwork.reviewed, protectExisting: existing.is_featured_manual,
    })
    : selectedHeader;
  let evidence = supplementalEvidence(igdbData, steamDet, steamAppId);
  const finalSS = evidence.galleryId ? igdbSS : ssUrls;
  const monetization = !offer ? "Unknown" : isFree ? "Free" : "Paid";
  const now = new Date().toISOString();

  const rec = {
    slug, title: canonicalProviderTitle(fullGame.name, relDate, steamDet), subtitle: null, cover_image: cover, header_image: header,
    screenshots: finalSS, platforms, genres, tags, developer: dev, publisher: pub,
    ...verifiedRelease, description: buildDesc(fullGame, igdbData, wikiData),
    score: finalScore, verdict_label: vl, verdict_summary: genSummary(fullGame.name, finalScore),
    pros: genPros(fullGame, steamRev, igdbData, curPlayers), cons: catalogueDrawbacks(fullGame, igdbData),
    monetization, performance_notes: "", monetization_notes: "",
    steam_url: steamAppId ? `https://store.steampowered.com/app/${steamAppId}` : null,
    play_store_url: playStoreUrl, review_count: revCount,
    steam_positive_count: sPos, steam_total_count: sTot,
    community_score: commScore, critic_score: critScore, critic_source_count: critN,
    confidence: conf, verdict_score: finalScore, user_score: sScore,
    featured: false, trending: false,
    rawg_id: fullGame.id, steam_app_id: steamAppId,
    price_current: offer?.priceCurrent ?? null, price_currency: offer?.priceCurrency ?? null,
    is_free: isFree, current_players: curPlayers,
    players_updated_at: curPlayers !== null ? now : null, peak_players_24h: null,
    trailer_url: ie?.trailerUrl ?? null, trailer_thumbnail: ie?.trailerThumbnail ?? null,
    igdb_id: existing?.igdb_id ?? artworkIgdb?.id ?? null, igdb_url: ie?.igdbUrl ?? null,
    igdb_rating: ie?.igdbRating ?? null, igdb_summary: ie?.igdbSummary ?? null,
    wikipedia_url: wikiUrl, wikipedia_excerpt: wikiExcerpt,
    metacritic_url: fullGame.metacritic_url ?? null,
    website_url: ie?.websiteUrl ?? fullGame.website ?? null,
    reddit_url: ie?.redditUrl ?? fullGame.reddit_url ?? null,
    steam_rating_label: sTot != null ? steamRev?.review_score_desc ?? null : null,
    rawg_metacritic: fullGame.metacritic ?? null, rawg_rating: fullGame.rating ?? null,
    score_source: scoreSrc,
    ...hltbPlaytimeFields(hltbData, now),
    last_enriched_at: now, enrichment_sources: sources,
    media_source: mediaSource,
    is_provisional: !knownFullRelease && verifiedRelease.release_status !== 'released' && !steamRev && !igdbData,
  };

  const [conflict] = await sql`
    SELECT 1 FROM public.games WHERE igdb_id = ${artworkIgdb?.id ?? null}
      AND id IS DISTINCT FROM ${existing?.id ?? null}::uuid
    UNION ALL
    SELECT 1 FROM public.game_sources WHERE game_id IS DISTINCT FROM ${existing?.id ?? null}::uuid
      AND ((source_name='rawg' AND source_game_id=${String(fullGame.id)})
        OR (source_name='igdb' AND source_game_id=${artworkIgdb ? String(artworkIgdb.id) : null})
        OR (source_name='steam' AND source_game_id=${steamAppId ? String(steamAppId) : null}))
    LIMIT 1`;
  if (conflict) return { success:false, deferCode:'ownership-conflict', message:'Provider identity belongs to another catalogue entry' };

  // ── 6. Upsert game ──
  const mappings = [['rawg', String(fullGame.id), 'https://rawg.io/games/' + fullGame.slug]];
  if (steamAppId) mappings.push(['steam', String(steamAppId), 'https://store.steampowered.com/app/' + steamAppId]);
  if (artworkIgdb && ie?.igdbId) mappings.push(['igdb', String(ie.igdbId), ie.igdbUrl]);
  async function bindSources(tx, owner) {
    // Even ON CONFLICT DO NOTHING fires the statement-level membership fence.
    // Read existing mappings without attempting to acquire ownership on Vercel.
    if (!process.env.VERDICT_VERCEL_HOME_CHUNK && !process.env.CATALOGUE_VERCEL_ROTATION)
      await tx`INSERT INTO public.game_sources (game_id, source_name, source_game_id, source_url)
      VALUES ${tx(mappings.map(row => [owner, ...row]))}
      ON CONFLICT (source_name, source_game_id) DO NOTHING`;
    const [owned] = await tx`SELECT COUNT(*)::int AS total FROM public.game_sources
      JOIN (VALUES ${tx(mappings.map(([name,id]) => [name,id]))}) AS wanted(provider, external_id)
        ON source_name = wanted.provider AND source_game_id = wanted.external_id
      WHERE game_id = ${owner}`;
    if (owned.total !== mappings.length) throw Error("Provider ownership changed during ingest");
    await saveRatingObservation(tx, owner, ratingObservation(igdbData, existing?.igdb_id ?? rec.igdb_id,options.playtimes));
  }

  let gameId;
  if (existing) {
    // UPDATE — preserve editorial fields that may have been manually edited
    // These fields are NEVER overwritten during re-enrichment:
    const ALWAYS_PRESERVE = new Set(["slug", "featured", "trending", "header_image"]);
    // These fields are only overwritten if the existing value is empty/null:
    const EDITORIAL_FIELDS = new Set([
      "title", "subtitle", "description", "cover_image",
      "screenshots", "pros", "cons", "verdict_summary",
      "performance_notes", "monetization_notes", "monetization",
      "developer", "publisher",
    ]);

    // Fetch current editorial values to check which ones are already set
    const [cur] = await sql`SELECT ${sql(["title","subtitle","description","cover_image",
      "screenshots","pros","cons","verdict_summary","performance_notes","monetization_notes",
      "monetization","developer","publisher","media_source","steam_url"])}, updated_at::text AS write_revision
      FROM games WHERE id = ${existing.id}`;

    // Do not adopt a revision written during provider I/O. A newer score,
    // manual credit or platform correction has priority over this observation.
    if (!cur?.write_revision || cur.write_revision !== existing.input_revision)
      return { success: false, deferCode: 'revision-changed', message: 'Catalogue revision changed during provider refresh' };
    let upd = {};
    for (const [key, val] of Object.entries(rec)) {
      if (ALWAYS_PRESERVE.has(key)) continue;
      if (EDITORIAL_FIELDS.has(key) && cur) {
        const curVal = cur[key];
        // Only overwrite if current DB value is empty/null/default
        const isEmpty = curVal === null || curVal === undefined || curVal === ""
          || (Array.isArray(curVal) && curVal.length === 0);
        if (!isEmpty) {
          // ══════════════════════════════════════════════════
          // NO-REGRESSION PROTECTION FOR MEDIA:
          // - Preserve a known portrait over a landscape fallback.
          // - IGDB portraits, then verified Steam portraits, then RAWG art.
          // ══════════════════════════════════════════════════
          if (key === 'cover_image' && preferExistingCover(cur.cover_image, rec.cover_image)) continue;
          if (key === "cover_image" && cur.media_source) {
            const existingSource = cur.media_source;
            const newSource = mediaSource;
            // Only overwrite if new source is better (lower priority number)
            if (!isMediaUpgrade(existingSource, newSource)) {
              if (process.env.DEBUG_MEDIA) {
                console.log(`  [no-regression] Keeping ${existingSource} cover, not replacing with ${newSource}`);
              }
              continue; // Keep existing better media
            }
            // Allow upgrade: e.g., replacing steam with igdb
            if (process.env.DEBUG_MEDIA) {
              console.log(`  [upgrade] Replacing ${existingSource} cover with ${newSource}`);
            }
          } else {
            continue; // preserve existing manual data for non-media fields
          }
        }
      }
      upd[key] = val;
    }
    // Keep the pair consistent when provider data is missing, conflicting
    // or editorially controlled. Never infer Paid from an absent free tag.
    delete upd.is_free;
    delete upd.monetization;
    if (offer && observed.is_free === isFree && observed.monetization && !existing.is_featured_manual && cur?.monetization === existing.monetization &&
        ['Paid','Free','Unknown',null].includes(cur.monetization)) {
      upd.is_free = observed.is_free;
      upd.monetization = observed.monetization;
    } else if (!offer || existing.is_free !== isFree || existing.monetization !== monetization) {
      for (const key of ['price_current','price_currency','price_lowest','price_deal_url']) delete upd[key];
    }
    // Metadata refresh must not reset a measured baseline or its timestamp.
    delete upd.current_players;
    delete upd.players_updated_at;
    delete upd.peak_players_24h;
    if (cur?.cover_image && !Object.hasOwn(upd, 'cover_image')) upd.media_source = cur.media_source;

    preserveRefreshEvidence(upd, existing, igdbData?.game_modes);
    if (compact) preserveCompactFields(upd, evidence, cur);
    let updateHeader = header && header !== existing.header_image;
    if (vercelRefresh) ({ upd, evidence, updateHeader } = vercelObservationPatch(upd, existing, evidence,
      { rawg:fullGame, igdb:igdbData, held, stored:cur?.screenshots }));
    if (held) { independentObservations(upd); updateHeader=false; }
    if (updateHeader || Object.keys(upd).length > 0) {
      const affected = await runCatalogueWrite(sql, "provider-ingest", async (tx, register) => {
        await bindRotationLease(tx,existing.id,options.lease);
        register([existing.id], [cur?.write_revision, upd, updateHeader, existing.header_image, mappings]);
        // Bind through text so postgres.js preserves fractional microseconds.
        const revision = tx` AND rawg_id IS NOT DISTINCT FROM ${existing.rawg_id}
          AND steam_app_id IS NOT DISTINCT FROM ${existing.steam_app_id}
          AND igdb_id IS NOT DISTINCT FROM ${existing.igdb_id}
          AND (${options.lease ?? null}::timestamptz IS NULL OR
            (is_refreshing IS TRUE AND refresh_started_at=${options.lease ?? null}::timestamptz))
          AND updated_at = ${cur?.write_revision ?? null}::text::timestamptz`;
        const result = updateHeader
          ? await tx`UPDATE games SET ${tx(upd)}, header_image = CASE WHEN header_image IS NOT DISTINCT FROM ${existing.header_image}
              AND (is_featured_manual IS NOT TRUE OR NULLIF(header_image, '') IS NULL)
              THEN ${header} ELSE header_image END WHERE id = ${existing.id}${revision}`
          : await tx`UPDATE games SET ${tx(upd)} WHERE id = ${existing.id}${revision}`;
        if (result.count !== 1) throw Error("Provider ingest game changed before source commit");
        await bindSources(tx, existing.id);
        return result.count;
      });
      if (affected !== 1) throw Error("Provider ingest game update could not be confirmed");
    } else {
      await sql.begin(tx => bindSources(tx, existing.id));
    }
    gameId = existing.id;
  } else {
    // INSERT
    const row = await sql.begin(async tx => {
      const [created] = await tx`INSERT INTO games ${tx(rec)} ON CONFLICT (slug) DO NOTHING RETURNING id`;
      if (created) await bindSources(tx, created.id);
      return created;
    });
    if (row) { gameId = row.id; }
    else return { success: false, deferCode: 'slug-claimed', message: "Catalogue slug claimed during ingest. Recheck identity before retrying." };
  }

  if (!gameId) return { success: false, deferCode: 'insert-unconfirmed', gameId: null, slug, title: fullGame.name, rawgId: fullGame.id, message: "DB insert failed.", alreadyExisted: false };

  const steamProof = vercelRefresh && sTot > 0 ? {app:steamAppId, positive:sPos, total:sTot} : null;
  return { success: true, ...(held ? {igdbReview:'igdb-edition-review'} : {}), metadataReceipt, steamProof, fullObservedAt:compact || held ? null : now, compact:!!compact, reusedGallery, evidence:rotation ? evidence : null, gameId, slug, title: fullGame.name, rawgId: fullGame.id, message: existing ? `"${fullGame.name}" refreshed.` : `"${fullGame.name}" ingested.`, alreadyExisted: !!existing };
}

// ══════════════════════════════════════════════════
// Re-Enrich Batch (Direct DB)
// ══════════════════════════════════════════════════
// Store counts only. Never turn a title, query, provider message or arbitrary
// return value into a persistent scheduler metadata key.
const deferralCodes = new Set([
  'title-rejected','missing-target','identity-changed','invalid-mapping',
  'igdb-edition-review','igdb-absent','igdb-nonbase','igdb-unknown-type','igdb-unavailable','igdb-unconfirmed',
  'rawg-mismatch','rawg-absent','rawg-uncertain','rawg-incomplete','excluded-title',
  'unmapped-mismatch','ownership-conflict','steam-mismatch','steam-multiple','steam-shared',
  'steam-claim-required','steam-detail-unavailable','steam-counts-invalid','steam-reviews-unavailable',
  'manual-score','admission-rejected','no-measured-score','revision-changed','slug-claimed','insert-unconfirmed',
]);
export function recordRefreshDeferral(coverage, code) {
  const key = deferralCodes.has(code) ? code : 'other';
  const counts = coverage.deferredReasons ??= {};
  counts[key] = (counts[key] ?? 0) + 1;
  coverage.deferred++;
}

/**
 * Find stale games and re-enrich them in batch.
 * @param {import('postgres').Sql} sql
 * @param {object} [options]
 * @param {number} [options.limit] - max games per run (default 10, max 50)
 */
export async function reEnrichBatch(sql, { limit = 10, excluded = [] } = {}) {
  const batchLimit = Math.min(Math.max(1, limit), admittedRotation?.games ?? 50);
  const deadline = Date.now()+35*60000;
  const ownerCheck = ownedRotationCandidate(sql, excluded.length > 0);
  // Fail before contacting providers or claiming games on an older schema.
  if (admittedRotation) await sql`SELECT compact_at,gallery_at,gallery_igdb_id,listing_at,listing_app_id FROM public.maintenance_item_due_state LIMIT 0`;
  const lockCutoff = new Date(Date.now() - 10 * 60000).toISOString();
  const priorityLimit = Math.min(Math.max(0, batchLimit - 1), 4);
  // Reuse the priority scan. Report target breaches even when all due
  // games are locked or backing off. Timestamps alone do not qualify growth.
  // Rotation checked the compact columns above. Legacy callers may be
  // running before the migration and retain the JSON lookup.
  const compactAt = admittedRotation ? sql`s.compact_at` : sql`(to_jsonb(s)->>'compact_at')::timestamptz`;
  const snapshot = await sql`
    WITH candidates AS MATERIALIZED (
      SELECT g.id, g.title, g.igdb_id, g.rawg_id, g.last_enriched_at, (g.rawg_id IS NULL OR g.rawg_id<=0) AS unmapped, g.players_updated_at, g.current_players,
        g.steam_app_id, g.is_adult, g.is_refreshing, g.refresh_started_at, g.release_date, g.trending, s.next_attempt_at, s.failures,
        greatest(CASE WHEN g.last_enriched_at<=now() THEN g.last_enriched_at END,
          CASE WHEN ${compactAt}<=now() THEN ${compactAt} END) AS core_at,
        ((g.release_date BETWEEN current_date - 30 AND current_date + 30 OR g.trending IS TRUE
      OR (g.steam_app_id IS NOT NULL AND g.rawg_id IS NOT NULL AND
        (g.release_status IN ('early_access','early-access') OR (g.release_status IS NULL AND 'Early Access' = ANY(g.tags)))))) IS TRUE AS urgent
      FROM public.games g
      LEFT JOIN public.maintenance_item_due_state s ON s.game_id = g.id AND s.job = 're-enrich'
    ), cohorts AS (
      SELECT urgent, count(*) AS total,
        count(*) FILTER (WHERE last_enriched_at IS NULL OR last_enriched_at > now()) AS unknown,
        count(*) FILTER (WHERE last_enriched_at BETWEEN
          now() - CASE WHEN urgent THEN interval '1 day' ELSE interval '45 days' END AND now()) AS fresh,
        floor(extract(epoch FROM now()-min(last_enriched_at) FILTER (WHERE last_enriched_at <= now()))/3600) AS oldest,
        count(*) FILTER (WHERE failures > 0 AND next_attempt_at > now()) AS backing_off,
        count(*) FILTER (WHERE steam_app_id > 0) AS steam_rows,
        count(*) FILTER (WHERE steam_app_id > 0 AND current_players >= 0
          AND players_updated_at BETWEEN now()-interval '24 hours' AND now()) AS recent_players,
        floor(extract(epoch FROM now()-min(players_updated_at) FILTER
          (WHERE steam_app_id > 0 AND current_players >= 0 AND players_updated_at <= now()))/3600) AS oldest_players
      FROM candidates GROUP BY urgent
    ), summary AS (
      SELECT jsonb_object_agg(CASE WHEN urgent THEN 'priority' ELSE 'rotation' END,
        jsonb_build_object('total',total,'unknown',unknown,'fresh',fresh,'backlog',total-fresh,
          'oldestHours',oldest,'backingOff',backing_off,'steamRows',steam_rows,
          'recentPlayerRows',recent_players,'oldestPlayerHours',oldest_players)) AS catalogue
      FROM cohorts
    )
    SELECT picked.*, summary.catalogue FROM summary LEFT JOIN (
      SELECT g.id, g.title, g.igdb_id, g.last_enriched_at, g.unmapped FROM candidates g WHERE urgent AND g.id <> ALL(${excluded}::uuid[])
      AND (NOT ${!!excluded.length} OR (g.is_adult IS FALSE AND NOT g.unmapped AND g.igdb_id>0))
      ${ownerCheck}
      AND CASE WHEN g.failures > 0 THEN g.next_attempt_at
        ELSE LEAST(g.next_attempt_at, COALESCE(g.core_at + interval '1 day', '-infinity')) END <= now()
      AND (g.is_refreshing IS DISTINCT FROM true OR g.refresh_started_at < ${lockCutoff} OR g.refresh_started_at IS NULL)
    ORDER BY (g.core_at IS NULL OR g.core_at < now()-interval '7 days') DESC,
      (g.release_date BETWEEN current_date - 30 AND current_date + 30) DESC NULLS LAST,
      g.trending DESC NULLS LAST, g.current_players DESC NULLS LAST, COALESCE(g.core_at, '-infinity'), g.id
    LIMIT ${priorityLimit}
    ) picked ON true`;
  const priority = await steamRefreshPriority(sql, snapshot.filter(game => game.id), { excluded, batchLimit, rotation: admittedRotation });
  const catalogue = snapshot[0]?.catalogue ?? null;
  // Keep at least half of deep rotation in strict oldest-due order.
  // Prefer games without a verified IGDB mapping for the remaining slots.
  const slots = batchLimit - priority.length;
  const observationsOnly = Boolean(admittedRotation?.fullOnly &&
    (process.env.VERDICT_VERCEL_HOME_CHUNK || process.env.CATALOGUE_VERCEL_ROTATION));
  const reserve = observationsOnly && excluded.length === 7 && batchLimit === 124 ? 50 : 0;
  const pool = await deepRotationCandidates(sql, { excluded, priority, slots:slots+reserve, lockCutoff, admitted:admittedRotation });
  const rotationRejected = new Map();
  const rotationEvidence = admittedRotation ? await collectRotationEvidence([...priority,...pool], ids =>
    igdbQ('games', `where id = (${ids.join(',')}); fields game_type,${igdbDetailFields}; limit ${ids.length};`),rotationRejected) : null;
  const rotating = reserve ? selectRotationWindow(pool, slots, rotationEvidence, rotationRejected) : pool;
  const all = interleaveRefresh(priority, rotating);
  const playtimes = admittedRotation ? await playtimeBatch(all.map(g=>g.igdb_id).filter(id=>rotationEvidence?.has(id)),igdbQ) : undefined;
  // Prefer supplemental calls for rows missing batched artwork evidence.
  // Provider response order cannot affect selection.
  const extras = admittedRotation ? supplementalCohort(priority,rotating,admittedRotation,rotationEvidence) : null;
  const log = [`Selected ${all.length} due games (${priority.length} priority, ${rotating.length} rotating)`];

  // Record only aggregate ages for rows already selected. Do not issue a
  // second catalogue scan or count missing observations as fresh.
  const metadataReceipts = [];
  const coverage = { ...(admittedRotation ? { deferFull:0, deferIgdb:0, rawgGalleryRequestsAvoided:0 } : {}), compactSuccess:0, fullSuccess:0, ...(admittedRotation?.fullOnly ? { fullRotationSuccess:0 } : {}), supplementalSuccess:0, batchedIgdb:rotationEvidence?.size ?? 0, priority: priority.length, rotating: rotating.length,
    missing: 0, oldestHours: null, exceptions: 0, deferred: 0, locked: 0 };
  let ok = 0, fail = 0;
  const reserveIds = new Set(reserve ? pool.slice(slots).map(row => row.id) : []);
  if (observationsOnly) {
    coverage.protectedMediaSkipped = 0;
    coverage.screened = pool.length + priority.length;
    coverage.reserveSelected = rotating.filter(row => reserveIds.has(row.id)).length;
    coverage.reserveFull = 0;
    coverage.batchedIgdb = all.filter(row => rotationEvidence.has(Number(row.igdb_id))).length;
    coverage.screenedIgdbRejected = rotationRejectionCounts([...priority,...pool],rotationRejected);
    coverage.igdbRejected = rotationRejectionCounts(all,rotationRejected);
    // Losing this bookkeeping only repeats the same screening next slot.
    try {
      coverage.nonbaseDeferred = await deferReplacedRows(sql, reserve ? replacedRotationRows(pool,rotating,rotationRejected) : []);
    } catch (error) {
      if (!['55P03','57014','25P04'].includes(error?.code)) throw error;
      coverage.nonbaseDeferred = 0;
      log.push('Replaced identities stay due. Checkpoint timed out.');
    }
  }
  const fullWrites=[];
  let budgetDeferred=0;
  for (const game of all) {
    const compact = Boolean(extras && !extras.has(game.id) && !game.unmapped);
    const decision = refreshAdmission({compact, observationsOnly, rotationEvidence, igdbId:game.igdb_id,
      heldEdition:rotationRejected.get(Number(game.igdb_id))==='edition',
      attempts:DEFAULT_ATTEMPTS, expired:Boolean(admittedRotation && Date.now() >= deadline)});
    if (decision==='stop') {
      budgetDeferred=all.length-ok-fail-coverage.locked;
      break;
    }
    // Keep deferred identities due. No lock, failure penalty or timestamp.
    if (decision!=='run') {
      budgetDeferred++;
      coverage[decision]++;
      continue;
    }
    const observed = new Date(game.last_enriched_at ?? NaN).getTime();
    if (!Number.isFinite(observed) || observed > Date.now()) coverage.missing++;
    else coverage.oldestHours = Math.max(coverage.oldestHours ?? 0, Math.floor((Date.now() - observed) / 3600000));
    const now = new Date().toISOString();
    // Acquire lock
    try {
      const acquire = tx => tx`UPDATE games SET is_refreshing = true, refresh_started_at = ${now}
      WHERE id = ${game.id}
        AND (is_refreshing = false OR is_refreshing IS NULL OR refresh_started_at < ${lockCutoff} OR refresh_started_at IS NULL) RETURNING id`;
      const [lk] = process.env.VERDICT_VERCEL_HOME_CHUNK || process.env.CATALOGUE_VERCEL_ROTATION
        ? await sql.begin(async tx => {
          await bindRotationLease(tx,game.id,now);
          return acquire(tx);
        }) : await acquire(sql);
      if (!lk) { coverage.locked++; log.push(`SKIP ${game.title} — locked`); continue; }
    } catch (error) {
      if (isInfrastructureDbError(error)) throw error;
      fail++;
      log.push(`FAIL ${game.title} - could not acquire refresh lock`);
      continue;
    }

    let succeeded = false, compactWritten = false, observedFields, reusedGallery, editionHeld;
    try {
      const r = await ingestGameDirect(sql, game.title, { forceRefresh: true, expectedGameId: game.id, lease:now, playtimes, rotationEvidence, rotationRejected, queuedIgdbId:game.igdb_id, rotating:compact });
      if (admittedRotation?.fullOnly && r.success && !r.igdbReview) {
        if (r.gameId!==game.id || !r.alreadyExisted || r.compact || !r.fullObservedAt)
          throw Error('Full refresh identity did not match the lease');
        fullWrites.push({id:r.gameId,steam:r.steamProof,at:r.fullObservedAt,rotation:game.dueDays===45,
          ...(process.env.VERDICT_VERCEL_HOME_CHUNK || process.env.CATALOGUE_VERCEL_ROTATION
            ? {lease:now,prior:game.last_enriched_at===null ? null : new Date(game.last_enriched_at).toISOString()} : {})});
      }
      if (r.igdbReview) {
        (coverage.igdbReview ??= []).push({id:game.id,igdb:game.igdb_id,reason:r.igdbReview});
        log.push('IGDB held for review: '+game.title);
      }
      if (r.partialProviderObservations) {
        (coverage.partialProviderObservations ??= []).push({id:game.id,...r.partialProviderObservations});
      }
      if (r.success && r.metadataReceipt) metadataReceipts.push({game:game.id,...r.metadataReceipt});
      succeeded = r.success;
      compactWritten = r.compact === true;
      editionHeld = r.success && r.igdbReview==='igdb-edition-review';
      if (editionHeld) coverage.partialProviders=(coverage.partialProviders??0)+1;
      observedFields = r.evidence;
      reusedGallery = r.reusedGallery;

      if (r.success && r.igdbReview) {
        // A verified partial refresh is never a full receipt or a failed lease.
        recordRefreshDeferral(coverage,r.igdbReview);
        fail++;
      } else if (r.success) { ok++; log.push(`OK ${game.title}`); }
      else {
        recordRefreshDeferral(coverage, r.deferCode);
        fail++;
        log.push(`FAIL ${game.title} — ${r.message}`);
      }
    } catch (e) {
      if (isInfrastructureDbError(e)) throw e;
      fail++;
      log.push(`ERR ${game.title} — ${e.message}`);
    }
    finally {
      const days = editionHeld ? 7 : admittedRotation && game.dueDays===45 ? 42 : game.dueDays;
      await finishRefresh(sql,game.id,now,succeeded,days,compactWritten,recordMaintenanceAttempt,observedFields);
    }
    if (succeeded && !coverage.igdbReview?.some(row=>row.id===game.id)) {
      if (compactWritten) coverage.compactSuccess++;
      else {
        coverage.fullSuccess++;
        if (admittedRotation?.fullOnly && game.dueDays === 45) coverage.fullRotationSuccess++;
        if (reusedGallery) coverage.rawgGalleryRequestsAvoided++;
        if (observationsOnly) {
          coverage.protectedMediaSkipped++;
          if (reserveIds.has(game.id)) coverage.reserveFull++;
        }
        coverage.supplementalSuccess++; // compatibility with previous scheduler receipts
      }
    }
    await new Promise(r => setTimeout(r, 500)); // rate limit
  }
  coverage.exceptions = fail - coverage.deferred;
  return { refreshed: ok, failed: fail, fullWrites, metadataReceipts, coverage, catalogue, budgetDeferred, total: all.length-budgetDeferred, fastPathCount: priority.length, staleCount: rotating.length, log };
}
