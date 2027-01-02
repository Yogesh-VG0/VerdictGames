import { appendFileSync } from 'node:fs';
import { upcomingRunMetadata, verifiedUpcomingSlot } from './lib/upcoming-slot.mjs';
import { connectDb, closeDb } from './lib/db-connect.mjs';
import { acquireLock, releaseLock, startRun, finishRun, isInfrastructureDbError } from './lib/scheduler-logger.mjs';
import { refreshCommunitySnapshots, refreshDiscoverySnapshot, prepareCatalogueDiscovery } from './lib/discovery-snapshot.mjs';
import { discoverIgdbDirect, ingestGameDirect, queryIgdbDirect } from './lib/ingest-pipeline.mjs';
import { missedStorefrontRelease, readIgdbStorefrontCohort, readNintendoDiscoveryCohort } from './lib/igdb-fallback.mjs';
import { rawgFetchJson } from './lib/rawg-client.mjs';
import { selectEssentialDiscoveryGames } from './lib/essential-discovery.mjs';
import { isPublicRawgContentAllowed } from '../src/lib/utils/public-safety.mjs';
import { slugify } from '../src/lib/utils/slug-format.mjs';
import { hasOptionalMaintenanceFetchCapacity, sharedRawgLimit } from './lib/maintenance-provider-budget.mjs';
import { calendarReviewSlot, pickIgdbStorefrontCandidate, pickNewIdentityCandidate, prepareHostedDiscoveryIdentity, prepareIgdbStorefrontIdentity,
  pickNintendoCandidate, prepareNintendoDiscoveryIdentity } from './lib/qualified-discovery-identity.mjs';

const mode = process.argv[2];
const jobs = { upcoming: 'refresh-upcoming-snapshot', popular: 'discover-steam-popular', deep: 'discover-games-deep' };
const job = jobs[mode];
if (!job) throw new Error('Expected upcoming, popular, or deep mode');
const sql = connectDb(job);
const lock = mode === 'upcoming' ? job : 'games-ingest';

async function steamJson(url) {
  const headers = new URL(url).origin === 'https://api.steampowered.com' && process.env.STEAM_API_KEY
    ? { 'x-webapi-key': process.env.STEAM_API_KEY } : undefined;
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(8000), redirect: 'error' });
  if (!response.ok) throw new Error(`Steam HTTP ${response.status}`);
  return response.json();
}

async function discoverPopular(cursor) {
  const chartUrl = new URL('https://api.steampowered.com/ISteamChartsService/GetMostPlayedGames/v1/');
  const chart = await steamJson(chartUrl);
  if (!Array.isArray(chart?.response?.ranks)) throw new Error('Steam Charts response is incomplete');
  const ids = [...new Set(chart.response.ranks.slice(0, 100).map(row => row.appid)
    .filter(id => Number.isSafeInteger(id) && id > 0 && id <= 2_147_483_647))];
  if (!ids.length) throw new Error('Steam Charts returned no valid identities');
  const existing = await sql`SELECT steam_app_id FROM public.games WHERE steam_app_id = ANY(${ids}::bigint[])`;
  const known = new Set(existing.map(row => Number(row.steam_app_id)));
  const missing = ids.filter(id => !known.has(id));
  const start = Math.max(0, missing.indexOf(cursor) + 1) % (missing.length || 1);
  const selected = [...missing.slice(start), ...missing.slice(0, start)].slice(0, sharedRawgLimit ? 1 : 3);
  let created = 0;
  let failed = 0;
  for (const appId of selected) {
    try {
      const details = await steamJson(`https://store.steampowered.com/api/appdetails?appids=${appId}&filters=basic`);
      const game = details[appId]?.data;
      if (game?.steam_appid !== appId || game.type !== 'game' || !game.name) { failed++; continue; }
      const result = await ingestGameDirect(sql, game.name, { expectedSteamAppId: appId });
      if (!result.success) failed++;
      else if (!result.alreadyExisted) created++;
    } catch (error) {
      if (isInfrastructureDbError(error)) throw error;
      failed++;
    }
  }
  return { scanned: ids.length, attempted: selected.length, created, failed, cursor: selected.at(-1) ?? null };
}

async function discoverDeep(cursor) {
  const page = Number.isSafeInteger(cursor) && cursor > 0 && cursor <= 100 ? cursor : 1;
  const data = await rawgFetchJson('/games', {
    attempts: 2, timeoutMs: 8000,
    params: { page, page_size: 40, ordering: '-metacritic', metacritic: '70,100', exclude_additions: true },
  });
  if (!Array.isArray(data.results)) throw new Error('Deep discovery response is incomplete');
  const eligible = data.results.slice(0, 40).filter(row =>
    row.slug && row.name && row.ratings_count >= 10 && isPublicRawgContentAllowed(row));
  const selected = (await selectEssentialDiscoveryGames(sql, eligible)).slice(0, sharedRawgLimit ? 2 : 4);
  let created = 0;
  let failed = 0;
  for (const game of selected) {
    const result = await ingestGameDirect(sql, game.name, { expectedSlug: game.slug, expectedRawgId: game.id });
    if (!result.success) failed++;
    else if (!result.alreadyExisted) created++;
  }
  // Revisit a partially processed page so the cap does not drop its remaining games.
  const next = selected.length === (sharedRawgLimit ? 2 : 4) && created > 0 && !failed ? page : data.next && page < 100 ? page + 1 : 1;
  return { scanned: data.results.length, attempted: selected.length, created, failed, cursor: next };
}

// These are private proposals only. All lanes still pass the same exact
// provider, alias, source and signed publication checks.
async function supplementalDiscovery(slot) {
  const now = new Date(slot);
  const hour = now.getUTCHours();
  const day = Math.floor(now.valueOf() / 86_400_000);
  if (![2, 8, 14].includes(hour) || !hasOptionalMaintenanceFetchCapacity('https://api.rawg.io', 3)) return [];
  const rawgPage = params => rawgFetchJson('/games', { attempts: 1, timeoutMs: 6500,
    params: { page_size: 24, exclude_additions: true, ...params } });
  if (hour === 8) {
    if (!hasOptionalMaintenanceFetchCapacity('https://api.steampowered.com', 3)) return [];
    const url = new URL('https://api.steampowered.com/ISteamChartsService/GetMostPlayedGames/v1/');
    const ranks = (await steamJson(url)).response?.ranks?.slice(0, 100) ?? [];
    const ids = ranks.map(row => row.appid).filter(id => Number.isSafeInteger(id) && id > 0 && id <= 2_147_483_647);
    if (!ids.length) return [];
    const known = await sql.begin('read only', async tx => {
      await tx`SET LOCAL lock_timeout='250ms'`;
      await tx`SET LOCAL statement_timeout='1200ms'`;
      await tx`SET LOCAL transaction_timeout='4500ms'`;
      return tx`SELECT steam_app_id FROM public.games WHERE steam_app_id = ANY(${ids}::bigint[])`;
    });
    const existing = new Set(known.map(row => Number(row.steam_app_id)));
    const missing = ids.filter(id => !existing.has(id));
    if (!missing.length) return [];
    const appId = missing[day % missing.length];
    const item = (await steamJson(`https://store.steampowered.com/api/appdetails?appids=${appId}&filters=basic`))[appId]?.data;
    if (item?.steam_appid !== appId || item.type !== 'game' || typeof item.name !== 'string' || item.name.length > 160) return [];
    const slug = slugify(item.name);
    return ((await rawgPage({ search: item.name, search_exact: true })).results ?? [])
      .filter(row => row.slug === slug && slugify(row.name ?? '') === slug)
      .slice(0, 1).map(row => ({ ...row, expectedSteamId: appId }));
  }
  const since = new Date(now.valueOf() - 30 * 86_400_000).toISOString().slice(0, 10);
  const params = hour === 2
    ? { dates: since + ',' + now.toISOString().slice(0, 10), ordering: '-added' }
    : { page: 1 + day % 32, ordering: '-metacritic', metacritic: '70,100' };
  return ((await rawgPage(params)).results ?? []).slice(0, 24).filter(row => row.ratings_count >= 10);
}

const source = mode === 'upcoming' ? upcomingRunMetadata(process.env) : {};
let locked = false;
let run;
try {
  locked = await acquireLock(sql, lock);
  if (locked) {
    run = await startRun(sql, job, source, { strict: true });
    if (mode === 'upcoming') {
      const stageDiscovery = process.env.CATALOGUE_HOSTED_DISCOVERY_CANDIDATES === 'true';
      const independentDiscovery = stageDiscovery && process.env.CATALOGUE_HOSTED_DISCOVERY_ENRICH_ENABLED === 'true' &&
        process.env.CATALOGUE_HOSTED_DISCOVERY_IGDB_STOREFRONT === 'true';
      const igdbOnly = independentDiscovery && process.env.DISCOVERY_PROVIDER === 'igdb';
      const scheduledAt = Date.parse(process.env.AUTOMATIC_SLOT);
      const turn = Math.floor((Number.isFinite(scheduledAt) ? scheduledAt : Date.now()) / 21_600_000);
      let proposal, snapshotReceipt, rawgSignals=[];
      const rankedSlot = independentDiscovery && !igdbOnly && source.nominal_slot && process.env.VERDICT_STOREFRONT_ADMISSION &&
        process.env.CATALOGUE_ROTATION_CLAIMED==='true' && process.env.CATALOGUE_SCOPED_PUBLICATION_HOLD==='true';
      const count = igdbOnly ? 0 : await refreshDiscoverySnapshot(sql, stageDiscovery ? async snapshot => {
        try {
          let supplemental = [];
          if (process.env.CATALOGUE_HOSTED_DISCOVERY_ROTATION === 'true') {
            try { supplemental = await supplementalDiscovery(process.env.AUTOMATIC_SLOT); }
            catch (error) {
              if (isInfrastructureDbError(error)) throw error;
              console.warn('::warning title=Supplemental discovery deferred::Upcoming qualification continues.');
            }
          }
          rawgSignals=[...snapshot.results,...supplemental];
          proposal = await prepareCatalogueDiscovery(sql, snapshot, supplemental, {
            slot: process.env.AUTOMATIC_SLOT, independent: independentDiscovery,
          });
        } catch {
          console.warn('::warning title=Catalogue discovery deferred::The prior candidate review remains in place.');
        }
      } : undefined, receipt => { snapshotReceipt = receipt; });
      let qualifiedIdentity;
      let identityQualification;
      let calendarCohort;
      const identityAttempts = [];
      let intake;
      if (rankedSlot && snapshotReceipt) {
        try {
          const {popularIntake}=await import('./lib/popular-intake.mjs');
          intake=await popularIntake(sql,source.nominal_slot,queryIgdbDirect,steamJson,rawgSignals,identityAttempts);
          qualifiedIdentity=intake.qualified[0]?.proof;
          identityQualification=qualifiedIdentity?'qualified':'deferred';
          console.log(JSON.stringify({recent90:{sample:intake.coverage.sample,present:intake.coverage.present},
            qualified:intake.qualified.length}));
        } catch(error) {
          if(isInfrastructureDbError(error)) throw error;
          console.warn('::warning::Ranked intake unavailable. Preserve the feed and retry next slot.');
        }
      }
      const consoleSlot = !rankedSlot && independentDiscovery && turn % 4 === 0 &&
        process.env.CATALOGUE_HOSTED_DISCOVERY_CONSOLE_STOREFRONT === 'true';
      if (consoleSlot) {
        const attempt = { lane: 'igdb-nintendo' };
        identityAttempts.push(attempt);
        identityQualification = 'deferred';
        try {
          if (!hasOptionalMaintenanceFetchCapacity('https://api.igdb.com', 2)) attempt.reason = 'provider-budget';
          else {
            const cohort = await readNintendoDiscoveryCohort(queryIgdbDirect, Date.now(), Math.floor(turn / 4));
            calendarCohort = { games: cohort, observed: Date.now() };
            const entry = await pickNintendoCandidate(sql, cohort, turn);
            if (entry) {
              attempt.slug = entry.slug;
              attempt.providerId = entry.game.id;
              qualifiedIdentity = await prepareNintendoDiscoveryIdentity(sql, entry.game, entry.url);
            }
            if (qualifiedIdentity) identityQualification = 'qualified';
            else attempt.reason = entry ? 'store-or-identity-evidence' : 'no-current-candidate';
          }
        } catch (error) {
          if (isInfrastructureDbError(error)) throw error;
          attempt.reason = 'provider-unavailable';
        }
      }
      if (!rankedSlot && !consoleSlot && independentDiscovery && (igdbOnly || turn % 2 === 1)) {
        const attempt = { lane: 'igdb-storefront' };
        identityAttempts.push(attempt);
        identityQualification = 'deferred';
        try {
          if (!hasOptionalMaintenanceFetchCapacity('https://api.igdb.com', 2) ||
              !hasOptionalMaintenanceFetchCapacity('https://store.steampowered.com', 1)) attempt.reason = 'provider-budget';
          else {
            const now = Date.now();
            const review = calendarReviewSlot(scheduledAt, now);
            if (review) attempt.calendarReviewDay = review.day;
            const retry = process.env.VERDICT_STOREFRONT_ADMISSION && Number.isFinite(scheduledAt) && !review
              ? await missedStorefrontRelease(sql, turn) : null;
            const cohort = await readIgdbStorefrontCohort(queryIgdbDirect, now, turn, review?.ids, retry);
            calendarCohort = { games: cohort, observed: Date.now() };
            const candidate = await pickIgdbStorefrontCandidate(sql, cohort, turn, new Date(now), review, retry);
            if (candidate) {
              attempt.providerId = candidate.id;
              attempt.slug = slugify(candidate.name);
              qualifiedIdentity = await prepareIgdbStorefrontIdentity(sql, candidate, { onDeferred: reason => { attempt.reason = reason; } });
              if (qualifiedIdentity) identityQualification = 'qualified';
            } else attempt.reason = 'no-current-candidate';
          }
        } catch (error) {
          if (isInfrastructureDbError(error)) throw error;
          attempt.reason = 'provider-unavailable';
        }
      }
      if (!rankedSlot && !qualifiedIdentity && !igdbOnly && process.env.CATALOGUE_HOSTED_DISCOVERY_ENRICH_ENABLED === 'true') {
        const first = pickNewIdentityCandidate(proposal);
        const next = first && proposal && pickNewIdentityCandidate({
          ...proposal, candidates: proposal.candidates.filter(row => row.slug !== first.slug && row.providerId !== first.providerId),
        });
        identityQualification = first ? 'deferred' : 'no-current-candidate';
        for (const candidate of [first, next]) {
          if (!candidate) break;
          const today = new Date(Number.isFinite(scheduledAt) ? scheduledAt : Date.now()).toISOString().slice(0, 10);
          const recent = !candidate.tba && candidate.releaseDate && candidate.releaseDate < today;
          const attempt = { slug: candidate.slug, providerId: candidate.providerId,
            lane: candidate.supplemental ? 'supplemental' : recent ? 'recent' : 'upcoming' };
          identityAttempts.push(attempt);
          let checked;
          try {
            checked = await prepareHostedDiscoveryIdentity(sql, candidate, { onDeferred: reason => { attempt.reason = reason; } });
          } catch (error) {
            if (isInfrastructureDbError(error)) throw error;
            attempt.reason = 'provider-unavailable';
          }
          if (checked?.state === 'qualified-private-proposal') {
            qualifiedIdentity = checked;
            identityQualification = 'qualified';
            break;
          }
          if (['provider-unavailable', 'provider-budget'].includes(attempt.reason)) break;
        }
      }
      const rankings = !igdbOnly && process.env.CATALOGUE_HOSTED_COMMUNITY_RANKINGS === 'true' ? await refreshCommunitySnapshots(sql, true) : [];
      const published = rankings.filter(result => result.ok);
      if (rankings.length) console.log(JSON.stringify({communityRankings: rankings}));
      if (rankings.some(result => !result.ok)) {
        console.warn('::warning title=Community rankings deferred::Check cohort receipts. Previous snapshots have been retained.');
      }
      // Optional evidence only after the feed and rankings. Never delay an
      // eligible admission or borrow requests from another job.
      let pairedReview;
      if (!igdbOnly && snapshotReceipt && source.nominal_slot &&
          process.env.VERDICT_PAIRED_MAPPING_REVIEW === 'evidence-v1' &&
          !qualifiedIdentity) {
        try {
          const {pairedReviewEnabled,reviewPublishedPair} = await import('./lib/paired-review-slot.mjs');
          if (pairedReviewEnabled(process.env,source.nominal_slot,sharedRawgLimit,
              hasOptionalMaintenanceFetchCapacity,Date.now())) {
            pairedReview = await reviewPublishedPair(sql,rawgFetchJson);
          }
        } catch {
          console.warn('::warning::Independent provider mapping review deferred. No claim proposed.');
        }
      }
      await finishRun(sql, run.id, { rows_scanned: count + published.reduce((sum, result) => sum + result.rows, 0),
        publicRefresh: snapshotReceipt && !igdbOnly ? 'refresh-upcoming-snapshot' : undefined,
        rows_updated: Number(!igdbOnly) + published.length, ...(igdbOnly && !qualifiedIdentity && {
          outcome: 'deferred', error_message: 'RAWG unavailable and no independent storefront identity qualified',
        }),
        metadata: { ...source, ...(pairedReview && {paired_review:pairedReview}), snapshot_rows: count, snapshot_outcome: igdbOnly ? 'rawg-deferred' : 'cache-verified',
          ...(snapshotReceipt && { snapshot_receipt: snapshotReceipt }),
          community_rankings: rankings, ...(stageDiscovery && {
          proposal_status: proposal ? 'persisted' : 'deferred', proposed_games: proposal?.candidates.length ?? 0,
            ...(proposal && { discovery_proposal: proposal, supplemental_proposals: proposal.candidates.filter(row => row.supplemental).length }),
            ...(identityQualification && { identity_qualification: identityQualification }),
            ...(identityAttempts.length && { identity_attempt: intake?.qualified[0]?.attempt ?? identityAttempts[0], identity_attempts: identityAttempts }),
           ...(intake?.expansion && { expansion:intake.expansion }),
          ...(intake && { recent90:intake.coverage, admission_candidates:intake.qualified.map(x=>x.proof) }),
          ...(qualifiedIdentity && { qualified_identity: qualifiedIdentity }),
        }) }, strict: true });
      if (snapshotReceipt) {
        console.log(JSON.stringify({ outcome: 'upcoming-cache-verified', ...snapshotReceipt }));
        if (source.nominal_slot && process.env.GITHUB_OUTPUT) {
          const slot = await verifiedUpcomingSlot(sql, run.id, source, snapshotReceipt);
          if (slot) {
            appendFileSync(process.env.GITHUB_OUTPUT, 'verified_upcoming_slot=' + slot + '\n');
            if (rankedSlot && slot.includes('T02:53:')) {
              try {
                const {pruneHistory}=await import('./lib/rotation-retention.mjs');
                console.log(JSON.stringify({expiredRefreshReceipts:await pruneHistory(sql)}));
              } catch {
                console.error('::error::Refresh undo retention transaction failed');
                process.exitCode=1;
              }
            }
            if (qualifiedIdentity && process.env.VERDICT_STOREFRONT_ADMISSION) {
              // Feed persistence has already succeeded. Never rewrite that receipt on a
              // later admission failure, or permit an ambiguous commit to be replayed.
              try {
                const {admitStorefront,admitBatch}=await import('./lib/storefront-admission.mjs');
                if(intake) await admitBatch(sql,run.id,source,intake.qualified,intake.expansion);
                else await admitStorefront(sql,run.id,source,qualifiedIdentity,identityAttempts[0]);
              } catch {
                console.error('::error title=Discovery admission stopped::Reconcile the stored reservation and publication receipt before any retry.');
                process.exitCode=1;
              }
            }
            if (!process.exitCode && independentDiscovery && process.env.VERDICT_CALENDAR_EVENTS === 'igdb-v1') {
              try {
                const {publishCalendarSnapshot, readCalendarWindow} = await import('./lib/calendar-snapshot.mjs');
                const feed = calendarCohort ?? await readCalendarWindow(slot, Date.now(),
                  hasOptionalMaintenanceFetchCapacity, queryIgdbDirect);
                if (feed?.games.length) {
                  const calendar = await publishCalendarSnapshot(sql, feed.games, feed.observed, slot);
                  if (calendar) console.log(JSON.stringify({ calendar }));
                }
              } catch {
                console.warn('::warning title=Calendar snapshot deferred::Keeping the previous snapshot.');
              }
            }
          }
          else console.warn('::warning::Upcoming cache stored but the scheduler receipt is deferred.');
        }
      }
    } else if (mode === 'deep' && process.env.DISCOVERY_PROVIDER === 'igdb') {
      const fallback = await discoverIgdbDirect(sql, { limit: 8 });
      await finishRun(sql, run.id, {
        rows_scanned: fallback.scanned, rows_created: fallback.created, rows_updated: fallback.updated,
        rows_skipped: fallback.skipped, metadata: fallback, outcome: 'deferred',
        error_message: 'RAWG deep discovery deferred after independent IGDB progress', strict: true,
      });
      console.warn('::warning title=RAWG deep discovery deferred::Independent IGDB progress was recorded.');
    } else {
      const [previous] = await sql`SELECT metadata FROM public.scheduler_runs WHERE job_name = ${job}
        AND metadata ? 'cursor' ORDER BY started_at DESC LIMIT 1`;
      const result = mode === 'popular' ? await discoverPopular(previous?.metadata?.cursor) : await discoverDeep(previous?.metadata?.cursor);
      const failed = result.attempted > 0 && result.failed === result.attempted;
      await finishRun(sql, run.id, {
        rows_scanned: result.scanned, rows_created: result.created, metadata: result,
        error_message: failed ? 'Every bounded discovery candidate was rejected' : null, strict: true,
      });
      if (failed) process.exitCode = 1;
    }
  }
} catch (error) {
  if (run) await finishRun(sql, run.id, { metadata: source, error_message: String(error.message).replace(/https?:\/\/\S+/g, '[url]') });
  console.error('Catalogue maintenance failed:', error.name);
  process.exitCode = 1;
} finally {
  if (locked) await releaseLock(sql, lock);
  await closeDb(sql, job);
}
