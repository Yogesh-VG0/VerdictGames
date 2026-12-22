#!/usr/bin/env node

/**
 * VERDICT.GAMES — Game Backfill Pipeline
 *
 * Fetches games from RAWG by year range and ingests missing ones.
 * Supports concurrency, configurable delay, and checkpoint/resume
 * so repeated runs don't restart from scratch.
 *
 * Usage:
 *   node scripts/backfill-games.mjs [options]
 *
 * Options:
 *   --year-from=2020     Start year (default: 2022)
 *   --year-to=2026       End year   (default: current year)
 *   --limit=60           Max games to ingest per run (default: 60)
 *   --concurrency=2      Parallel ingest workers (default: 2, max: 5)
 *   --delay-ms=100       Delay between ingest batches in ms (default: 100)
 *   --no-resume          Ignore saved checkpoint and start fresh
 *   --dry-run            Print candidates without ingesting
 *
 * Checkpoint file: .backfill-checkpoint.json (gitignored)
 * Required env: DATABASE_URL, RAWG_API_KEY
 * Optional env: TWITCH_CLIENT_ID, TWITCH_CLIENT_SECRET (for IGDB enrichment)
 */

import { readFileSync, writeFileSync, existsSync } from "fs";
import { startRun, finishRun, acquireLock, releaseLock, checkMinInterval, isInfrastructureDbError } from './lib/scheduler-logger.mjs';
import { connectDb, closeDb } from './lib/db-connect.mjs';
import { ingestGameDirect } from './lib/ingest-pipeline.mjs';
import {sharedRawgLimit} from './lib/maintenance-provider-budget.mjs';
import { rawgFetchJson } from './lib/rawg-client.mjs';

// ── Load .env for local dev ──
try {
  const env = readFileSync(".env", "utf8");
  for (const line of env.split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i === -1) continue;
    const key = t.slice(0, i).trim();
    if (!process.env[key]) process.env[key] = t.slice(i + 1).trim();
  }
} catch { /* Use process environment variables. */ }

// ── Args ──
const args = Object.fromEntries(
  process.argv.slice(2)
    .filter((a) => a.startsWith("--"))
    .map((a) => {
      const [k, v] = a.slice(2).split("=");
      return [k, v ?? true];
    })
);

const YEAR_FROM    = parseInt(args["year-from"]   ?? "2022");
const YEAR_TO      = parseInt(args["year-to"]     ?? String(new Date().getFullYear()));
const LIMIT        = Math.max(1, Math.min(sharedRawgLimit ? 2 : 60, parseInt(args["limit"] ?? "60") || 6));
const MAX_PAGES    = Math.max(1, Math.min(10, parseInt(args["pages"] ?? "4") || 2));
const CONCURRENCY  = Math.max(1, Math.min(5, parseInt(args["concurrency"] ?? process.env.SCHEDULER_INGEST_CONCURRENCY ?? "2") || 2));
const DELAY_MS     = parseInt(args["delay-ms"]     ?? "500");
const DRY_RUN      = args["dry-run"] === true;
const NO_RESUME    = args["no-resume"] === true;
const PAGE_SIZE    = 40;
const CHECKPOINT   = ".backfill-checkpoint.json";
const INGEST_LOCK  = "games-ingest";

const RAWG_KEY     = process.env.RAWG_API_KEY;

const MIN_RAWG_RATING    = 3.0;
const MIN_RATINGS_COUNT  = 20;

if (!RAWG_KEY) { console.error("✗ RAWG_API_KEY not set"); process.exit(1); }

const sql = connectDb("backfill-games");

// ── Helpers ──

function slugifyTitle(str) {
  return str.toLowerCase()
    .replace(/['']/g, "")
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function normTitle(str) {
  return str.toLowerCase().replace(/[^a-z0-9]/g, "");
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function rawgFetch(path) {
  const url = new URL(path, "https://rawg.invalid");
  return rawgFetchJson(url.pathname, {
    params: Object.fromEntries(url.searchParams),
  });
}

// ── Concurrency pool ──
// Runs up to `concurrency` async tasks in parallel.
async function withConcurrency(items, concurrency, fn) {
  const results = [];
  let idx = 0;
  let fatalError = null;
  async function worker() {
    while (idx < items.length && !fatalError) {
      const i = idx++;
      try {
        results[i] = await fn(items[i], i);
      } catch (err) {
        fatalError ??= err;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  if (fatalError) throw fatalError;
  return results;
}

// ── Checkpoint ──
function loadCheckpoint() {
  if (NO_RESUME || !existsSync(CHECKPOINT)) return null;
  try {
    return JSON.parse(readFileSync(CHECKPOINT, "utf8"));
  } catch { return null; }
}

function saveCheckpoint(state) {
  try {
    writeFileSync(CHECKPOINT, JSON.stringify(state, null, 2));
  } catch { /* non-fatal */ }
}

function clearCheckpoint() {
  try {
    if (existsSync(CHECKPOINT)) writeFileSync(CHECKPOINT, "{}");
  } catch { /* non-fatal */ }
}

// ── Main ──

console.log("═══════════════════════════════════════════");
console.log("  VERDICT.GAMES — Game Backfill Pipeline");
console.log(`  Years: ${YEAR_FROM}–${YEAR_TO} | Limit: ${LIMIT} | Concurrency: ${CONCURRENCY} | Delay: ${DELAY_MS}ms${DRY_RUN ? " | DRY RUN" : ""}`);
console.log(`  ${new Date().toISOString()}`);
console.log("═══════════════════════════════════════════\n");

// Skip if last successful run was less than 11 hours ago (effective "every 12h" with hourly trigger)
if (!DRY_RUN) {
  const MIN_INTERVAL_HOURS = parseFloat(process.env.BACKFILL_INTERVAL_HOURS || "11");
  const shouldRun = await checkMinInterval(sql, 'backfill-games', MIN_INTERVAL_HOURS);
  if (!shouldRun) { await closeDb(sql, 'backfill-games'); process.exit(0); }
}

// Discovery and backfill share a lock because both run the same DB-heavy pipeline.
if (!DRY_RUN) {
  const locked = await acquireLock(sql, INGEST_LOCK);
  if (!locked) { await closeDb(sql, 'backfill-games'); process.exit(0); }
}
const schedulerRun = !DRY_RUN ? await startRun(sql, 'backfill-games', { yearFrom: YEAR_FROM, yearTo: YEAR_TO, limit: LIMIT }) : { id: null };

let caughtError = null;
try {
  // Load or init checkpoint
  const checkpoint = loadCheckpoint() ?? {};
  const resumeYear   = checkpoint.lastYear  ?? YEAR_TO;
  const resumePage   = checkpoint.lastPage  ?? 1;
  const isResuming   = !NO_RESUME && (checkpoint.lastYear || checkpoint.lastPage);
  if (isResuming) console.log(`♻ Resuming from year ${resumeYear}, page ${resumePage}\n`);

  // Record ingest run
  let runId = null;
  if (!DRY_RUN) {
    try {
      const [run] = await sql`
        INSERT INTO ingest_runs (run_type, status, metadata)
        VALUES ('backfill', 'running', ${JSON.stringify({ year_from: YEAR_FROM, year_to: YEAR_TO, limit: LIMIT, concurrency: CONCURRENCY })})
        RETURNING id
      `;
      runId = run?.id;
      console.log(`📝 Ingest run: ${runId}\n`);
    } catch (e) {
      if (isInfrastructureDbError(e)) throw e;
      console.log(`⚠ Could not create ingest_run record: ${e.message}`);
    }
  }

  let fetched = 0;
  let ingested = 0;
  let skipped = 0;
  let errors = 0;
  const errorDetails = [];
  let rawgRequests = 0;
  let rawgFailures = 0;

  // ── Year loop ──
  years: for (let year = resumeYear; year >= YEAR_FROM; year--) {
    if (fetched >= LIMIT) break;

    const dateFrom = `${year}-01-01`;
    const dateTo   = year === new Date().getFullYear() ? new Date().toISOString().slice(0, 10) : `${year}-12-31`;
    const startPage = (year === resumeYear && isResuming) ? resumePage : 1;

    console.log(`\n🗓  ${year}: RAWG pages starting at p${startPage}...`);

    let page = startPage;
    let yearNew = 0;

    while (fetched < LIMIT) {
      if (rawgRequests >= MAX_PAGES) {
        if (!DRY_RUN) saveCheckpoint({ lastYear: year, lastPage: page });
        break years;
      }
      let data;
      try {
        rawgRequests++;
        data = await rawgFetch(`/games?dates=${dateFrom},${dateTo}&ordering=-rating&page=${page}&page_size=${PAGE_SIZE}&metacritic=60,100&exclude_additions=true`);
        if (!Array.isArray(data?.results)) throw new Error("Backfill source page is incomplete");
      } catch (e) {
        rawgFailures++;
        if (!DRY_RUN) saveCheckpoint({ lastYear: year, lastPage: page });
        console.log(`  ✗ RAWG error p${page}: ${e.message}`);
        break years;
      }

      const source = data.results.slice(0, PAGE_SIZE);
      const ids = source.map(g => g.id).filter(id => Number.isSafeInteger(id) && id > 0 && id <= 2_147_483_647);
      const slugs = source.filter(g => g.name).map(g => slugifyTitle(g.name));
      const existingRows = await sql`SELECT slug, title, rawg_id FROM public.games
        WHERE slug = ANY(${slugs}::text[]) OR rawg_id = ANY(${ids}::int[])`;
      const existingIds = new Set(existingRows.map(row => row.rawg_id));
      const existingSlugs = new Set(existingRows.map(row => row.slug));
      const existingTitles = new Set(existingRows.map(row => normTitle(row.title)));
      const rawGames = source.filter((g) => {
        if ((g.rating ?? 0) < MIN_RAWG_RATING) return false;
        if ((g.ratings_count ?? 0) < MIN_RATINGS_COUNT) return false;
        if (!g.name || !g.slug || !ids.includes(g.id)) return false;
        const s = slugifyTitle(g.name);
        const n = normTitle(g.name);
        if (existingIds.has(g.id) || existingSlugs.has(s) || existingTitles.has(n)) { skipped++; return false; }
        return true;
      });

      if (rawGames.length === 0) {
        if (!data.next) {
          if (!DRY_RUN) saveCheckpoint({ lastYear: year - 1, lastPage: 1 });
          break;
        }
        page++;
        if (!DRY_RUN) saveCheckpoint({ lastYear: year, lastPage: page });
        continue;
      }

      const remaining = LIMIT - fetched;
      const errorsBefore = errors;
      if (DRY_RUN) {
        rawGames.slice(0, LIMIT - fetched).forEach((g) => {
          console.log(`  [DRY] ${g.name} (${year}, ★${g.rating})`);
          fetched++;
          yearNew++;
        });
      } else {
        // ── Ingest batch with concurrency (local pipeline) ──
        const batch = rawGames.slice(0, LIMIT - fetched);

        await withConcurrency(batch, CONCURRENCY, async (rawgGame) => {
          const slug  = slugifyTitle(rawgGame.name);
          const title = normTitle(rawgGame.name);

          try {
            const result = await ingestGameDirect(sql, rawgGame.name, { expectedSlug: rawgGame.slug, expectedRawgId: rawgGame.id });
            if (result.success) {
              if (result.alreadyExisted) skipped++;
              else ingested++;
              existingSlugs.add(slug);
              existingTitles.add(title);
              console.log(`  ✓ [${ingested}] ${rawgGame.name} (${year})`);
            } else {
              console.log(`  ✗ ${rawgGame.name} — ${result.message}`);
              errors++;
              errorDetails.push({ title: rawgGame.name, error: result.message });
            }
          } catch (e) {
            if (isInfrastructureDbError(e)) throw e;
            console.log(`  ✗ ${rawgGame.name} — ${e.message}`);
            errors++;
            errorDetails.push({ title: rawgGame.name, error: e.message });
          }
          await sleep(200);
        });

        fetched += batch.length;
        yearNew += batch.length;
      }

      const pageFinished = rawGames.length <= remaining && errors === errorsBefore;
      if (!DRY_RUN) saveCheckpoint({
        lastYear: pageFinished && !data.next ? year - 1 : year,
        lastPage: pageFinished ? (data.next ? page + 1 : 1) : page,
      });
      console.log(`  p${page}: +${rawGames.length} candidates (${yearNew} this year, ${fetched}/${LIMIT} total)`);

      if (!pageFinished) break years;
      if (!data.next) break;
      page++;
      await sleep(DELAY_MS);
    }

    console.log(`  Year ${year} complete: ${yearNew} games queued`);
  }

  if (rawgRequests > 0 && rawgFailures === rawgRequests) {
    throw new Error(`All ${rawgRequests} RAWG backfill requests failed`);
  }
  if (fetched > 0 && ingested === 0 && errors === fetched) {
    throw new Error(`All ${fetched} backfill candidate ingestions failed`);
  }

  // All done — clear checkpoint so next full run starts fresh
  if (!DRY_RUN && (loadCheckpoint()?.lastYear ?? YEAR_TO) < YEAR_FROM) clearCheckpoint();

  // Finalize ingest run
  if (!DRY_RUN && runId) {
    await sql`
      UPDATE ingest_runs SET
        status = 'completed',
        finished_at = NOW(),
        games_processed = ${fetched},
        games_created = ${ingested},
        errors = ${errors},
        error_details = ${JSON.stringify(errorDetails)}
      WHERE id = ${runId}
    `;
  }

  console.log("\n═══════════════════════════════════════════");
  console.log(`  Fetched: ${fetched} | Ingested: ${ingested} | Skipped (dup): ${skipped} | Errors: ${errors}`);
  if (DRY_RUN) console.log("  ⚠ DRY RUN — no games were actually ingested");
  console.log("  ✅ Done!");
  console.log("═══════════════════════════════════════════\n");

  if (!DRY_RUN) {
    await finishRun(sql, schedulerRun.id, {
      rows_scanned: fetched,
      rows_created: ingested,
      rows_skipped: skipped,
      metadata: { errors, rawgRequests, rawgFailures, yearFrom: YEAR_FROM, yearTo: YEAR_TO },
      outcome: rawgFailures || errors ? 'deferred' : null,
    });
  }
} catch (err) {
  caughtError = err;
  const errorMessage = err?.message ?? String(err);
  console.error(`❌ Backfill games failed: ${errorMessage}`);
  if (!DRY_RUN) {
    try {
      await finishRun(sql, schedulerRun.id, { error_message: errorMessage });
    } catch (logError) {
      console.error(`❌ Could not record backfill failure: ${logError.message}`);
    }
  }
} finally {
  if (!DRY_RUN) {
    await releaseLock(sql, INGEST_LOCK);
  }
  await closeDb(sql, 'backfill-games');
}

if (caughtError) {
  process.exit(1);
}
