#!/usr/bin/env node
import { isPublicRawgContentAllowed } from '../src/lib/utils/public-safety.mjs';

/**
 * VERDICT.GAMES — Scheduler: Discover New Games
 *
 * Fetches trending/new/popular games from RAWG and ingests each
 * directly via the local ingest pipeline (no Vercel API calls).
 *
 * Command: node scripts/heroku-discover-games.mjs
 *
 * Required environment variables:
 *   RAWG_API_KEY or TWITCH_CLIENT_ID + TWITCH_CLIENT_SECRET,
 *   DATABASE_URL or SUPABASE_DB_URL
 *   (optional) TWITCH_CLIENT_ID, TWITCH_CLIENT_SECRET for IGDB enrichment
 */

// Hosted schedulers inject environment variables.
// For local testing, load .env file.
try {
  const { readFileSync } = await import("fs");
  const env = process.env.VERDICT_LOCAL_VERIFY==='1' ? '' : readFileSync(".env", "utf8");
  for (const line of env.split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i === -1) continue;
    const key = t.slice(0, i).trim();
    if (!process.env[key]) process.env[key] = t.slice(i + 1).trim();
  }
} catch {
  // .env not found; use process environment variables.
}

import { ingestDiscoveryCandidate } from "./lib/discovery-candidate.mjs";
import { startRun, finishRun, acquireLock, releaseLock, checkMinInterval, isInfrastructureDbError } from './lib/scheduler-logger.mjs';
import { connectDb, closeDb } from './lib/db-connect.mjs';
import { ingestGameDirect, discoverIgdbDirect } from './lib/ingest-pipeline.mjs';
import {sharedRawgLimit} from './lib/maintenance-provider-budget.mjs';
import {maintenanceSource, discoveryOutcome} from './lib/catalogue-receipts.mjs';
import { rawgFetchJson } from './lib/rawg-client.mjs';
import { refreshDiscoverySnapshot, refreshCommunitySnapshots } from './lib/discovery-snapshot.mjs';
import { selectEssentialDiscoveryGames } from './lib/essential-discovery.mjs';

const RAWG_KEY     = process.env.RAWG_API_KEY;
const DEEP         = process.argv.includes("--deep");
const ESSENTIAL    = !DEEP && process.argv.includes("--essential");
const source=maintenanceSource(process.env,'discover-standard');
const JOB_NAME     = DEEP ? "discover-games-deep" : "discover-games";
const CONCURRENCY  = Math.max(1, Math.min(5, parseInt(process.env.SCHEDULER_INGEST_CONCURRENCY ?? "2") || 2));
const DELAY_MS     = 300;
const INGEST_LOCK  = "games-ingest";

if (!RAWG_KEY && !(process.env.TWITCH_CLIENT_ID && process.env.TWITCH_CLIENT_SECRET)) { console.error("No discovery provider configured"); process.exit(1); }

const sql = connectDb("discover-games");

// ── Helpers ──
async function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function rawgFetch(endpoint, params = {}, limit = 40) {
  const json = await rawgFetchJson(`/${endpoint}`, {
    params: { page_size: limit, ...params },
  });
  if (!Array.isArray(json?.results)) throw Error('Missing RAWG discovery list');
  return json.results;
}

function formatDateRange(daysBack, daysForward) {
  const now = new Date();
  const from = new Date(now); from.setDate(from.getDate() - daysBack);
  const to = new Date(now); to.setDate(to.getDate() + daysForward);
  return `${from.toISOString().slice(0, 10)},${to.toISOString().slice(0, 10)}`;
}

async function withConcurrency(items, concurrency, fn) {
  let idx = 0;
  let fatalError = null;
  async function worker() {
    while (idx < items.length && !fatalError) {
      const i = idx++;
      try {
        await fn(items[i], i);
      } catch (err) {
        fatalError ??= err;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  if (fatalError) throw fatalError;
}

// ── Main ──
const start = Date.now();
console.log("═══════════════════════════════════════════");
console.log("  VERDICT.GAMES — Discover New Games (Local Pipeline)");
const mode = DEEP ? "deep" : ESSENTIAL ? "essential" : "standard";
console.log(`  Mode: ${mode} | Concurrency: ${CONCURRENCY}`);
console.log(`  ${new Date().toISOString()}`);
console.log("═══════════════════════════════════════════\n");

// ── Locking & interval ──
let run = null;
const MIN_INTERVAL = parseFloat(process.env.DISCOVER_INTERVAL_HOURS || "5");
const shouldRun = await checkMinInterval(sql, JOB_NAME, MIN_INTERVAL);
if (!shouldRun) { console.log("⏭ Skipping — last run too recent"); await closeDb(sql, JOB_NAME); process.exit(0); }

const locked = await acquireLock(sql, INGEST_LOCK);
if (!locked) { console.log("🔒 Another game ingest run is active"); await closeDb(sql, 'discover-games'); process.exit(0); }
try {
  run = await startRun(sql, JOB_NAME, { ...source, mode }, {strict:true});
  const now = new Date();
  const currentYear = now.getFullYear();
  const lastMonth    = formatDateRange(30, 0);
  const upcoming     = formatDateRange(0, 180);
  const recentWindow = formatDateRange(90, 0);
  const thisYear     = `${currentYear}-01-01,${currentYear}-12-31`;
  const lastYear     = `${currentYear - 1}-01-01,${currentYear - 1}-12-31`;

  // ── Step 1: Fetch game lists from RAWG (standalone process, no Vercel timeout) ──
  console.log("📡 Step 1: Fetching game lists from RAWG...\n");

  let snapshotCount;
  try {
    if(process.env.DISCOVERY_PROVIDER==='igdb') throw new Error('RAWG health gate selected independent discovery');
    if (process.env.DISCOVERY_REFRESH_UPCOMING !== 'false') {
      snapshotCount = await refreshDiscoverySnapshot(sql);
    } else {
      const [snapshot] = await sql`SELECT fetched_at >= now() - interval '8 hours' AS fresh
        FROM public.gx_cache WHERE feed_key = 'discovery:rawg:upcoming:v1'`;
      // Keep the daily fallback available after a missed independent run.
      if (!snapshot?.fresh) snapshotCount = await refreshDiscoverySnapshot(sql);
    }
    if (process.env.CATALOGUE_HOSTED_COMMUNITY_RANKINGS !== 'true') {
      console.log('Community ranking snapshot refresh:',await refreshCommunitySnapshots(sql));
    }
  }
  catch (error) {
    if(isInfrastructureDbError(error)) throw error;
    const fallback=await discoverIgdbDirect(sql);
    console.log('RAWG unavailable; independent IGDB essential-metadata progress:',fallback);
    await finishRun(sql,run.id,{outcome:'deferred',rows_scanned:fallback.scanned,rows_created:fallback.created,rows_updated:fallback.updated,
      rows_skipped:fallback.skipped,error_message:'RAWG discovery unavailable; IGDB fallback completed',
      metadata:{...fallback,...source},strict:true});
    // Preserve repeated-provider-outage alerts despite useful IGDB progress.
    const recent=await sql`SELECT status FROM scheduler_runs WHERE job_name=${JOB_NAME} ORDER BY started_at DESC LIMIT 3`;
    const repeated=recent.length===3&&recent.every(row=>row.status==='deferred');
    if(repeated) console.error('::error title=Repeated RAWG discovery outage::Three consecutive attempts were deferred from RAWG; IGDB progress is recorded.');
    await releaseLock(sql,INGEST_LOCK);await closeDb(sql,JOB_NAME);process.exit(repeated?1:0);
  }
  if (snapshotCount !== undefined) console.log(`Published upcoming discovery snapshot: ${snapshotCount} provider records`);
  const fetches = [
    rawgFetch("games", { ordering: "-added", dates: recentWindow }, 40),
    rawgFetch("games", { ordering: "-released", dates: lastMonth }, 40),
    rawgFetch("games", { ordering: "-added", dates: upcoming }, 40),
  ];
  if (!ESSENTIAL) {
    fetches.push(
      rawgFetch("games", { ordering: "-metacritic", dates: thisYear, metacritic: "60,100" }, 40),
      rawgFetch("games", { ordering: "-metacritic", dates: lastYear, metacritic: "70,100" }, 40),
      rawgFetch("games", { ordering: "-rating", metacritic: "80,100" }, 40),
      rawgFetch("games", { ordering: "-added", metacritic: "1,100" }, 40),
      rawgFetch("games", { ordering: "-rating" }, 40),
    );

    // Platform-specific
    const platforms = [
      { id: "187", name: "PS5" }, { id: "186", name: "Xbox Series" },
      { id: "7", name: "Switch" }, { id: "18", name: "PS4" }, { id: "21", name: "Android" },
    ];
    for (const plat of platforms) {
      fetches.push(rawgFetch("games", { platforms: plat.id, ordering: "-metacritic", metacritic: "60,100" }, 40));
      fetches.push(rawgFetch("games", { platforms: plat.id, ordering: "-rating" }, 40));
      fetches.push(rawgFetch("games", { platforms: plat.id, ordering: "-added", dates: recentWindow }, 20));
    }

    // Genre-specific
    const genres = ["action", "rpg", "adventure", "strategy", "shooter", "puzzle", "platformer", "racing", "sports", "simulation", "indie", "fighting"];
    for (const genre of genres) {
      fetches.push(rawgFetch("games", { genres: genre, ordering: "-rating", metacritic: "65,100" }, 40));
      fetches.push(rawgFetch("games", { genres: genre, ordering: "-added", dates: recentWindow }, 20));
    }

    // Multi-page top rated
    for (let p = 1; p <= 5; p++) {
      fetches.push(rawgFetch("games", { ordering: "-metacritic", metacritic: "70,100", page: String(p) }, 40));
    }

    // Recent years
    for (let y = currentYear - 5; y <= currentYear; y++) {
      fetches.push(rawgFetch("games", { ordering: "-metacritic", dates: `${y}-01-01,${y}-12-31`, metacritic: "60,100" }, 40));
    }

    if (DEEP) {
      for (const genre of genres) {
        for (let p = 2; p <= 3; p++) {
          fetches.push(rawgFetch("games", { genres: genre, ordering: "-rating", page: String(p) }, 40));
        }
      }
      for (const plat of platforms) {
        for (let p = 2; p <= 4; p++) {
          fetches.push(rawgFetch("games", { platforms: plat.id, ordering: "-rating", page: String(p) }, 40));
        }
      }
      for (let y = currentYear - 10; y <= currentYear - 6; y++) {
        fetches.push(rawgFetch("games", { ordering: "-metacritic", dates: `${y}-01-01,${y}-12-31`, metacritic: "70,100" }, 40));
      }
      for (let p = 2; p <= 10; p++) {
        fetches.push(rawgFetch("games", { ordering: "-metacritic", metacritic: "70,100", page: String(p) }, 40));
      }
    }
  }

  const fetchResults = await Promise.allSettled(fetches);
  const allLists = fetchResults
    .filter((result) => result.status === "fulfilled")
    .map((result) => result.value);
  const failedFetches = fetchResults.length - allLists.length;
  const failureMessages = fetchResults
    .filter((result) => result.status === "rejected")
    .map((result) => result.reason?.message ?? String(result.reason));
  const minimumSuccessfulFetches = Math.ceil(fetches.length * 0.75);
  if (allLists.length < minimumSuccessfulFetches) {
    const firstFailure = failureMessages[0] ? ` First error: ${failureMessages[0]}` : "";
    throw new Error(`RAWG discovery failed ${failedFetches}/${fetches.length} list requests.${firstFailure}`);
  }
  if (failedFetches > 0) {
    console.warn(`  ⚠ Continuing after ${failedFetches}/${fetches.length} RAWG list requests failed`);
    for (const message of [...new Set(failureMessages)].slice(0, 3)) {
      console.warn(`    - ${message}`);
    }
  }

  // Deduplicate by slug
  const seen = new Set();
  const rawGames = [];
  for (const list of allLists) {
    for (const game of list) {
      if (!seen.has(game.slug)) {
        seen.add(game.slug);
        rawGames.push(game);
      }
    }
  }

  console.log(`  Found ${rawGames.length} unique games from ${fetches.length} RAWG queries`);

  // ── Quality gates: filter out junk before ingesting ──
  const DLC_PATTERNS = [
    /:\s*(episode|part|chapter|act)\s+\w+$/i,
    /\b(dlc|expansion|season pass|starter pack|upgrade|bundle)\b/i,
    /\s-\s+(the\s+)?\w+\s+(dlc|pack|edition)$/i,
  ];
  const JUNK_TAGS = new Set(["mod","mods","fan-made","fan game"]);
  const MIN_RATING = 2.5;       // RAWG rating 1-5
  const MIN_RATINGS_COUNT = 5;  // at least 5 ratings on RAWG

  function isDLC(game) {
    const name = game.name || "";
    // Check name patterns
    if (DLC_PATTERNS.some(p => p.test(name))) return true;
    // RAWG marks DLC/add-ons with added_by_status.toplay being very low and no metacritic
    // Also check if parent game exists (slug contains base game slug)
    return false;
  }

  function hasAdultOrJunkTags(game) {
    const tags = (game.tags ?? []).map(t => (t.name || t.slug || "").toLowerCase());
    return !isPublicRawgContentAllowed(game) || tags.some(t => JUNK_TAGS.has(t));
  }

  const allGames = rawGames.filter(game => {
    // Skip games with very low/no ratings (obscure junk)
    if ((game.ratings_count ?? 0) < MIN_RATINGS_COUNT && !game.metacritic) return false;
    // Skip very low rated games
    if (game.rating && game.rating < MIN_RATING && (game.ratings_count ?? 0) > 20) return false;
    // Skip DLC/expansions
    if (isDLC(game)) return false;
    // Skip adult/junk content
    if (hasAdultOrJunkTags(game)) return false;
    return true;
  });

  const filtered = rawGames.length - allGames.length;
  console.log(`  After quality filtering: ${allGames.length} games (${filtered} filtered out)\n`);
  const gamesToIngest = ESSENTIAL ? await selectEssentialDiscoveryGames(sql, allGames, sharedRawgLimit ? 1 : undefined) : allGames;
  console.log(`  Selected for ingestion: ${gamesToIngest.length}`);

  // ── Step 2: Ingest each game via local pipeline (direct DB) ──
  console.log("🔄 Step 2: Ingesting games via local pipeline...\n");

  let newCount = 0, existedCount = 0, failedCount = 0;
  const newGames = [];
  const errors = [];

  await withConcurrency(gamesToIngest, CONCURRENCY, async (game) => {
    try {
      const result = await ingestDiscoveryCandidate(sql, game, ingestGameDirect);
      if (result.success && result.alreadyExisted) {
        existedCount++;
      } else if (result.success) {
        newCount++;
        newGames.push(game.name);
        console.log(`  ✓ [${newCount}] ${game.name}`);
      } else {
        failedCount++;
        errors.push(`${game.name}: ${result.message}`);
      }
    } catch (e) {
      if (isInfrastructureDbError(e)) throw e;
      failedCount++;
      errors.push(`${game.name}: ${e.message}`);
    }
    await sleep(DELAY_MS);
  });

  const elapsed = ((Date.now() - start) / 1000).toFixed(1);

  const outcome=discoveryOutcome(gamesToIngest.length,newCount,existedCount,failedCount,failedFetches);
  const diagnostic='Discovery '+outcome+' with '+failedCount+' failed candidates and '+failedFetches+' failed lists';
  if (outcome!=='success') console.warn('::warning::'+diagnostic);
  console.log(diagnostic);
  console.log(`   Discovered: ${allGames.length}`);
  console.log(`   New ingested: ${newCount}`);
  console.log(`   Already existed: ${existedCount}`);
  console.log(`   Failed: ${failedCount}`);
  console.log(`   Time: ${elapsed}s`);

  if (newGames.length > 0) {
    console.log(`\n🆕 New games:`);
    for (const name of newGames.slice(0, 30)) console.log(`   + ${name}`);
    if (newGames.length > 30) console.log(`   ... and ${newGames.length - 30} more`);
  }

  if (errors.length > 0) {
    console.log(`\n⚠ Errors (first 10):`);
    for (const err of errors.slice(0, 10)) console.log(`   - ${err}`);
  }

  await finishRun(sql, run.id, {
    strict: true,
    outcome, error_message:outcome==='success' ? null : diagnostic,
    rows_scanned: allGames.length,
    rows_created: newCount,
    rows_skipped: existedCount,
    metadata: { ...source, failedFetches, selected:gamesToIngest.length, elapsed, failed: failedCount, deep: DEEP, queries: fetches.length },
  });
  if (outcome==='error') process.exitCode=1;
} catch (err) {
  console.error(`❌ Discovery failed:`, err.message);
  if (run) {
    try {
      await finishRun(sql, run.id, { error_message: err.message, metadata:source });
    } catch (logError) {
      console.error(`❌ Could not record discovery failure: ${logError.message}`);
    }
  }
  await releaseLock(sql, INGEST_LOCK);
  await closeDb(sql, 'discover-games');
  process.exit(1);
}

await releaseLock(sql, INGEST_LOCK);
await closeDb(sql, 'discover-games');
