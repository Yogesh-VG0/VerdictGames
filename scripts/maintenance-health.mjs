import { dailyMetadataSummary } from './lib/metadata-report.mjs';
import {slotPace,inspectSlotOutcomes,rotationGateAlerts,reserveYield,enrichmentAlerts,inspectEnrichmentWindow,inspectSteamCollection,inspectStorefrontReceipts} from './lib/catalogue-receipts.mjs';
import {vercelRotation} from '../ops/maintenance-cron/vercel-rotation.mjs';
import {recordReviewDeadline} from './lib/review-deadline.mjs';
import { readRecentReviewCoverage } from './lib/review-incremental-coverage.mjs';
import { inspectReviewSnapshot } from './lib/review-rotation.mjs';
import { inspectCoverageSnapshot, inspectRotationJournal, journalCoverageAlerts, rotationReach } from './lib/enrichment-capacity.mjs';
import { essentialClaims, readClaimAudit } from '../ops/maintenance-cron/audit-slots.mjs';
import { appendFileSync } from 'node:fs';
import { connectDb, closeDb } from './lib/db-connect.mjs';

const expectations = { 'refresh-trending': 18 };
const collector = 'steam-score-correction-collect';
if (process.env.CATALOGUE_BOUNDED_STEAM_SCORE_CORRECTIONS === 'true') expectations[collector] = 12;
// Vercel qualification is owned by the existing snapshot job. A successful
// snapshot is not evidence of an inserted identity or a public release.
let activeRotation=vercelRotation(process.env);
if (!activeRotation && process.env.CATALOGUE_INDEPENDENT_HEALTH === 'true' && process.env.CATALOGUE_VERCEL_ROTATION) {
  try {
    const { resolveWriter } = await import('../ops/maintenance-cron/writer-revision.mjs');
    console.log('Verified pinned writer configuration '+resolveWriter(process.env));
    activeRotation=true;
  } catch {
    console.error('::error::Writer revision or controller could not be verified');
  }
}
if (activeRotation) Object.assign(expectations, {'re-enrich': 24, 'refresh-upcoming-snapshot':12});
else if (process.env.CATALOGUE_SCOPED_PUBLICATION_HOLD !== 'true') Object.assign(expectations, {
  're-enrich': 36,
  'discover-games': 36,
  'discover-steam-popular': 36,
  'discover-games-deep': 24 * 9,
  'backfill-games': 24 * 9,
});
if (process.env.CATALOGUE_UPCOMING_CRON_ENABLED === 'true') expectations['refresh-upcoming-snapshot'] = 12;
if (process.env.CATALOGUE_PLAYER_CRON_ENABLED === 'true') expectations['refresh-player-counts'] = 4;
if (process.env.CATALOGUE_REVIEW_CRON_ENABLED === 'true') expectations['refresh-steam-reviews'] = 24 * 6;
if (process.env.CATALOGUE_CURATED_CRON_ENABLED === 'true') expectations['seed-curated-lists'] = 24 * 9;
if (process.env.CATALOGUE_BOUNDED_STEAM_REVIEWS === 'true') expectations['refresh-steam-reviews'] = 24;
if (process.env.CATALOGUE_BOUNDED_CURATION === 'true') expectations['seed-curated-lists'] = 24;
if (process.env.CATALOGUE_BOUNDED_MOBILE_REVERIFY === 'true') expectations['mobile-store-reverify'] = 48;
if (process.env.CATALOGUE_MOBILE_CRON_ENABLED === 'true') {
  expectations['backfill-mobile-android'] = 24 * 9;
  expectations['backfill-mobile-ios'] = 24 * 9;
}
const sql = connectDb('maintenance-health');
try {
  const { rows, receipts, fullSlots, collection } = await sql.begin('isolation level repeatable read read only', async tx => {
    await tx`SET LOCAL lock_timeout='250ms'`;
    await tx`SET LOCAL statement_timeout='1200ms'`;
    await tx`SET LOCAL transaction_timeout='4500ms'`;
    const rows = await tx`
    SELECT job_name,
      min(started_at) FILTER (WHERE status IN ('skipped','deferred') AND (latest IS NULL OR started_at>latest)) as first_skip,
      max(started_at) FILTER (WHERE status IN ('skipped','deferred')) as last_skip,
      max(finished_at) FILTER (WHERE status = 'success') AS last_success,
      max(finished_at) FILTER (WHERE status = 'success' AND (rows_created>0 OR rows_updated>0)) AS last_change,
      sum(coalesce(rows_created,0)::bigint+coalesce(rows_updated,0))
        FILTER (WHERE status='success' AND finished_at>=now()-interval '24 hours') AS changes_day,
      max(finished_at) FILTER (WHERE status IN ('error', 'deferred')) AS last_problem
    FROM (
      SELECT job_name,started_at,finished_at,status,rows_created,rows_updated,
             max(finished_at) FILTER (WHERE status='success') OVER (PARTITION BY job_name) AS latest
      FROM public.scheduler_runs
      WHERE NOT (coalesce(metadata,'{}') ? 'admission_parent') AND job_name = ANY(${Object.keys(expectations)}::text[]) AND started_at >= now() - interval '10 days'
        AND finished_at BETWEEN started_at AND now()
    ) AS recent
    GROUP BY job_name
    `;
    const receipts = activeRotation ? await tx`
      SELECT status, started_at, rows_updated::int AS rows_updated, metadata
      FROM public.scheduler_runs
      WHERE job_name='re-enrich' AND status IN ('success','deferred','error')
        AND started_at>=now()-interval '25 hours' AND finished_at BETWEEN started_at AND now()
        AND finished_at>=now()-interval '24 hours'
      ORDER BY started_at LIMIT 4` : [];
    const fullSlots = activeRotation ? {...inspectEnrichmentWindow(receipts), reserve:reserveYield(receipts)} : null;
    const collection = expectations[collector] ? inspectSteamCollection(await tx`
      SELECT rows_scanned::int, rows_updated::int, metadata
      FROM public.scheduler_runs WHERE job_name=${collector} AND status='success'
        AND started_at>=now()-interval '24 hours' AND finished_at BETWEEN started_at AND now()
      ORDER BY started_at DESC LIMIT 6`) : null;
    return { rows, receipts, fullSlots, collection };
  });
  const rollingReviews=await readRecentReviewCoverage(sql).catch(()=>null);
  // Keep the previous exact check until every range has a recent verified
  // sample. A rolling result is dated separately from the last exact result.
  const reviews = rollingReviews?.totals ? null : await inspectReviewSnapshot(sql);
  const timeouts=rollingReviews?.totals?null:await recordReviewDeadline(sql,reviews===null,process.env.GITHUB_RUN_ID);
  const summary = ['Successful job receipts cover the last ten days. Reported row changes may include repeat updates. Publication requires a separate receipt.', '',
    '| Worker | Last success (UTC) | Last success reporting changes (UTC) | Rows reported changed in 24h | Last failure or deferral (UTC) |',
    '| --- | --- | --- | --- | --- |'];
  const stale = rotationGateAlerts(process.env);
  if (process.env.CATALOGUE_INDEPENDENT_HEALTH === 'true') {
    try {
      const {checkDiscovery} = await import('./lib/discovery-health.mjs');
      const discovery = await checkDiscovery(sql,process.env.DISCOVERY_RUN_READER);
      console.log('Saved discovery',JSON.stringify(discovery));
      stale.push(...discovery.alerts);
    } catch {
      stale.push('discovery job or snapshot readback unavailable');
    }
  }
  if (process.env.CATALOGUE_VERCEL_ROTATION && !activeRotation)
    stale.push('Vercel enrichment pin or admission conditions changed');
  if (activeRotation) {
    try {
      const intake = await sql.begin('read only', async tx => {
        await tx`SET LOCAL statement_timeout='1200ms'`;
        await tx`SET LOCAL lock_timeout='200ms'`;
        return inspectStorefrontReceipts(await tx`
          SELECT coalesce(r.metadata->>'nominal_slot',r.metadata->>'admission_slot') AS slot,
            (r.metadata ? 'admission_candidates' OR r.metadata ? 'admission_parent') AS ranked,
            (r.metadata->>'admission_ordinal')::int AS ordinal,
            r.metadata#>>'{expansion,generation}' AS expansion_generation,
            r.metadata->>'storefront_reservation' AS reservation,
            r.metadata->>'storefront_confirmation' AS confirmation,
            d.generation, d.game_id, d.published_at,
            r.status='success' AND r.finished_at BETWEEN r.started_at AND now()
              AND d.published_at BETWEEN r.finished_at AND now()
              AND d.slug=r.metadata#>>'{qualified_identity,record,slug}'
              AND g.slug=d.slug AND g.id IS NOT NULL AND w.game_id IS NULL AS visible
          FROM (SELECT id,metadata,finished_at,status,started_at FROM public.scheduler_runs
            WHERE job_name='refresh-upcoming-snapshot' AND
              (metadata ? 'storefront_reservation' OR metadata ? 'storefront_confirmation'
                OR finished_at BETWEEN now()-interval '30 hours' AND now()-interval '20 minutes')
            OFFSET 0) r
          LEFT JOIN catalogue_mutation.discovery_release d ON d.run_id=r.id
          LEFT JOIN public.games g ON g.id=d.game_id
          LEFT JOIN catalogue_mutation.scoped_withdrawal w ON w.game_id=d.game_id
          WHERE (r.metadata ? 'storefront_reservation' OR r.metadata ? 'storefront_confirmation'
              OR (r.finished_at BETWEEN now()-interval '30 hours' AND now()-interval '20 minutes'
                AND (r.metadata->>'nominal_slot' ~ 'T(08|20):53:00[.]000Z$' OR r.metadata ? 'admission_candidates')
                AND r.metadata#>>'{identity_attempt,lane}' IN ('igdb-storefront','igdb-nintendo')
                AND r.metadata#>>'{qualified_identity,state}'='qualified-private-proposal'
                AND r.metadata#>>'{qualified_identity,record,release_status}' IN ('released','upcoming')))
            AND (d.published_at IS NULL OR d.published_at>=now()-interval '24 hours'
              OR r.metadata->>'storefront_reservation' IS DISTINCT FROM r.metadata->>'storefront_confirmation')
          ORDER BY (r.metadata->>'storefront_reservation' IS DISTINCT FROM r.metadata->>'storefront_confirmation') DESC,
            r.finished_at DESC
          LIMIT 25`);
      });
      summary.push(`| Scheduled storefront insertions | Matched publication and confirmation | Distinct games | ${intake.confirmed} | ${intake.invalid} unresolved |`);
      if (intake.invalid) stale.push('unresolved storefront publication receipts');
    } catch (error) {
      console.error('Storefront receipt SQL status', /^[0-9A-Z]{5}$/.test(error?.code) ? error.code : 'unavailable');
      summary.push('| Scheduled storefront insertions | Readback unavailable | - | - | - |');
      stale.push('storefront publication readback unavailable');
    }
  }
  // GitHub can start this check five hours late. Use a window that still
  // covers yesterday's 20:53 slot, and leave running jobs their full hour.
  if (activeRotation) {
    try {
      const claims = await readClaimAudit(sql, essentialClaims(process.env));
      const finished = await sql.begin('read only', async tx => {
        await tx`SET LOCAL statement_timeout='1200ms'`;
        await tx`SET LOCAL lock_timeout='200ms'`;
        return tx`SELECT job_name, status, rows_updated::int, started_at, metadata->>'github_run_id' AS run_id,
            CASE WHEN finished_at BETWEEN started_at AND now() THEN finished_at END AS finished_at,
            metadata->>'nominal_slot' AS slot FROM public.scheduler_runs
          WHERE job_name IN ('re-enrich','refresh-upcoming-snapshot','refresh-player-counts','refresh-trending')
            AND NOT (coalesce(metadata,'{}') ? 'admission_parent') AND started_at>=now()-interval '31 hours'`;
      });
      const {missing, failed, empty} = inspectSlotOutcomes(claims, finished);
      summary.push(`| Hosted slots, 30h to 90m ago | ${claims.length} expected | ${missing.length} missing, incomplete or duplicated | ${failed.length} failed | ${empty.length} empty activity refreshes |`);
      if (missing.length) stale.push('missing, duplicated or unfinished scheduled slots (' + missing.slice(0,4).join(', ') + ')');
      if (failed.length) stale.push('failed scheduled slots (' + failed.slice(0,4).join(', ') + ')');
      if (empty.length) stale.push('empty activity refreshes (' + empty.slice(0,4).join(', ') + ')');
    } catch {
      stale.push('scheduled slot audit unavailable');
    }
  }
  for (const [job, hours] of Object.entries(expectations)) {
    // Verified pace replaces the success label for enrichment below.
    if (activeRotation && job === 're-enrich') continue;
    const row = rows.find(item => item.job_name === job);
    const last = row?.last_success;
    const cutoff = Date.now()-86400000;
    if (row?.first_skip && +new Date(row.first_skip)<=cutoff && +new Date(row.last_skip)>cutoff
        && (!last || +new Date(last)<=cutoff)) stale.push(job+' skipped for 24 hours');
    if (!last || Date.now() - new Date(last).getTime() > hours * 3_600_000) stale.push(job);
    summary.push(`| ${job} | ${last?.toISOString() ?? 'Unavailable'} | ${row?.last_change?.toISOString() ?? '-'} | ${row?.changes_day ?? 0} | ${row?.last_problem?.toISOString() ?? '-'} |`);
  }
  if (collection) {
    if (collection.invalid || !collection.slots) stale.push('missing or invalid Steam correction evidence');
    else {
      summary.push('', `Steam evidence in 24 hours across ${collection.slots} slots. Checked ${collection.scanned}, prepared ${collection.prepared}. No publication credit.`);
      if (collection.stalled) stale.push('Steam correction work pending without new evidence in 24 hours');
    }
  }
  if (fullSlots) {
    const differences = dailyMetadataSummary(receipts);
    summary.push('', '### Catalogue field checks', '', differences);
    console.log(differences);
    const reserve = fullSlots.reserve;
    if (!reserve) stale.push('unverifiable enrichment reserve yield');
    else if (reserve.measured) {
      summary.push('', 'Reserve yield over 24 hours',
        `${reserve.written} journal-verified full writes from ${reserve.selected} reserve selections across ${reserve.measured} measured slots. Included in full writes below.`);
      console.log(JSON.stringify({reserveYield:reserve}));
    }
    summary.push('', 'Full enrichment receipts over 24 hours',
      `${fullSlots.slots} successful slots, ${fullSlots.verified} full writes, ${fullSlots.rotating} rotating writes and ${fullSlots.invalid} invalid receipts. Deferred slots contributed ${fullSlots.deferredWrites} additional verified writes in ${fullSlots.deferredSlots} slots and do not satisfy the success check. Failed slots contributed ${fullSlots.errorWrites} verified writes in ${fullSlots.errorSlots} slots and remain failures. Repeat games count only once in catalogue coverage below.`, '');
  }
  if (rollingReviews?.totals) {
    const {totals,first,last,partitions}=rollingReviews;
    console.log(JSON.stringify({steamReviewRollingCensus:rollingReviews}));
    summary.push('', '### Rolling Steam review census', '',
      `${partitions} ranges measured between ${first} and ${last}. Each range has its own observation time.`,
      `${totals.fresh72}/${totals.total} within 72 hours, ${totals.fresh45} within 45 days, ${totals.backlog} unconfirmed in 45 days, and ${totals.week} within seven days at their respective observations.`,
      `${totals.unattended} without an attempt in 45 days, ${totals.failed} with failures, and ${totals.unverified} mappings without unique ownership evidence.`);
    if(totals.week<Math.ceil(totals.total*7/45)||totals.unattended>0) {
      console.warn('::warning title=Steam excerpt backlog::Check rolling coverage, eligibility, quarantines and provider failures.');
    }
  } else if (reviews === null) {
    const message = 'Steam review coverage did not complete within its statement or transaction deadline. No cache age or completeness established.';
    summary.push('', '### Steam review excerpts', '', message);
    if (timeouts>=3) {
      console.error('::error title=Steam review coverage unavailable::'+message+' Consecutive timeouts: '+timeouts);
      process.exitCode = 1;
    } else console.warn('::warning title=Steam review coverage unavailable::'+message+' Consecutive timeouts: '+timeouts+'/3');
  } else {
    console.log(JSON.stringify({steamReviewCache:reviews}));
    summary.push('', '### Steam review excerpts across all positive Steam mappings',
      '', `${reviews.fresh72}/${reviews.total} within 72 hours, ${reviews.fresh45} within 45 days. Oldest confirmed cache ${reviews.oldest_hours ?? 'unknown'} hours.`,
      '', `${reviews.week} within seven days, ${reviews.unattended} without an attempt in 45 days, ${reviews.failed} with failures, ${reviews.missingOrInconsistent} missing or inconsistent. ${reviews.unverified} mappings lack a unique active owner and matching source claim.`);
    if (reviews.belowPace || reviews.unattended > 0) {
      const required = Math.ceil(reviews.total / 45);
      summary.push('', 'Target '+required+' verified excerpts per day. The four daily single probes cannot clear this backlog. Hourly batches need a current approved pressure receipt, live paging and a successful database probe.');
      console.warn('::warning title=Steam excerpt backlog::Check rotation throughput, eligibility, quarantines and provider failures.');
    }
  }
  let journal;
  if (activeRotation) {
    try {
      journal = await inspectRotationJournal(sql);
      console.log(JSON.stringify({rotationJournal:journal}));
      summary.push('', '### Full refreshes with matching sealed journal evidence',
        '', `${journal.fresh}/${journal.total} distinct games in 45 days. ${journal.unproven} lack current proof. ${journal.expiring_day} expire within 24 hours and ${journal.expiring_week} within seven days.`,
        '', `${journal.day} in 24 hours against ${journal.required_per_day} required. Shortfall ${journal.daily_shortfall}. Seven-day count ${journal.week}. At that pace the remaining games would need ${journal.days_at_weekly_pace ?? 'an unknown number of'} days even ignoring expirations and eligibility limits.`,
        '', `Journal size ${journal.journal_bytes} of ${journal.journal_limit} bytes. ${journal.unsealed} unreverted entries still unsealed after an hour.`);
      if (journal.unsealed) stale.push('unsealed refresh journal entries');
      if (journal.journal_bytes >= journal.journal_limit) stale.push('refresh journal capacity exhausted');
      else if (journal.journal_bytes >= journal.journal_limit * 0.8)
        console.warn('::warning title=Refresh journal capacity::At least 80% used. Review retention and recovery before the writer reaches its limit.');
      stale.push(...journalCoverageAlerts(journal));
    } catch (error) {
      console.error('Sealed journal SQL status', /^[0-9A-Z]{5}$/.test(error?.code) ? error.code : 'unavailable');
      summary.push('', 'Sealed journal coverage unavailable. No credit inferred from timestamps or slot counts.');
      stale.push('sealed journal coverage unavailable');
    }
  }
  const coverage = await inspectCoverageSnapshot(sql);
  const dailyTarget = journal?.required_per_day ?? coverage?.required_per_day;
  if (activeRotation) stale.push(...enrichmentAlerts(fullSlots, dailyTarget && slotPace(receipts, dailyTarget)));
  const reach = activeRotation ? await rotationReach(sql) : null;
  if (activeRotation && !reach) console.warn('::warning title=Rotation eligibility unavailable::The population snapshot exceeded its deadline.');
  if (reach) {
    console.log(JSON.stringify({rotationReach:reach}));
    summary.push('', '### Games the rotation can reach',
      '', `${reach.eligible}/${reach.total} pass the identity checks for a refresh. ${reach.unmapped} lack a RAWG or IGDB ID, ${reach.unclaimed} lack a valid source claim, ${reach.shared} have claims but share a provider ID and ${reach.unsafe} are withdrawn, adult or unclassified.`,
      '', `Missing RAWG only: ${reach.rawg_only}. Missing IGDB only: ${reach.igdb_only}. Missing both: ${reach.missing_both}. Of those missing RAWG only, ${reach.paired_without_rawg} have distinct claimed Steam and IGDB identifiers. Check these for RAWG links separately. Source observations do not count as full refreshes.`,
      '', `${reach.waiting} overdue and waiting, ${reach.rejected} in retry after a rejected attempt. Oldest waiting ${reach.oldest_waiting_hours ?? 'none'} h.`);
    if (reach.eligible < reach.total) console.warn(`::warning title=Games outside the rotation::${reach.total-reach.eligible} records need identity review before enrichment can reach them.`);
  }
  if (!coverage) {
    summary.push('', 'Full enrichment coverage unavailable. The snapshot exceeded its deadline. No partial counts accepted.');
    stale.push('full enrichment coverage unavailable');
  } else {
    const held=process.env.CATALOGUE_SCOPED_PUBLICATION_HOLD==='true';
    console.log(JSON.stringify({fullEnrichment:coverage,publicationHeld:held,activeRotation}));
    summary.push('', '### Enrichment timestamps from all writers',
      '', `${coverage.fresh}/${coverage.total} current within 45 days. ${coverage.backlog} overdue or unknown, ${coverage.unknown} missing or future dated, ${coverage.ancient} older than 90 days.`,
      '', `Compact only job observations: ${coverage.compact_week} games in seven days, ${coverage.compact_fresh} in 45 days. Core coverage from either pass: ${coverage.core_fresh}/${coverage.total} distinct games in 45 days. Compact passes never advance full coverage.`,
      '', `IGDB screenshot evidence within 45 days: ${coverage.gallery_fresh}/${coverage.gallery_scope} mapped, oldest ${coverage.gallery_oldest_hours ?? 'unknown'} h. Steam listing evidence: ${coverage.listing_fresh}/${coverage.listing_scope} mapped, oldest ${coverage.listing_oldest_hours ?? 'unknown'} h. Unknown data or changed identities do not count as verified.`,
      '', `Distinct games with a full enrichment timestamp in the last 24 hours: ${coverage.full_day}. Target: ${coverage.required_per_day}. Shortfall: ${coverage.full_day_deficit}. Includes all writers. Scheduled readbacks and publication are verified separately.`,
      '', `Oldest known age ${coverage.oldest_hours ?? 'unavailable'} hours. Distinct rows in seven days ${coverage.week}. Minimum steady pace ${coverage.distinct_week_floor} per week before priority repeats.`);
    summary.push('', '### Games with current core and applicable supplementary evidence',
      '', `${coverage.field_fresh}/${coverage.total} within 45 days. Backlog ${coverage.field_backlog}, including ${coverage.field_unknown} unknown. Oldest complete evidence ${coverage.field_oldest_hours ?? 'unknown'} h.`,
      '', `${coverage.field_week} distinct games covered in seven days against a steady-state target of ${coverage.distinct_week_floor}. Minimum daily pace ${coverage.required_per_day}. These counts exclude shared or mismatched provider observations.`);
    if (coverage.field_week_deficit > 0 && coverage.field_backlog > 0) {
      console.warn(`::warning title=Field coverage below required pace::Short by ${coverage.field_week_deficit} distinct games over seven days. Backlog ${coverage.field_backlog}. Publication hold active = ${held}.`);
    }
    if (coverage.gallery_fresh < coverage.gallery_scope || coverage.listing_fresh < coverage.listing_scope) {
      console.warn('::warning title=Supplemental evidence incomplete::Review missing IGDB galleries and Steam listing coverage.');
    }
    if (coverage.below_pace) {
      console.warn('::warning title=Full enrichment below required pace::Review provider capacity and rotation. Publication hold active = '+held);
      if (held && !activeRotation && process.env.CATALOGUE_INDEPENDENT_HEALTH==='true' && coverage.full_day_deficit>0)
        stale.push('publication hold with full enrichment below both daily and weekly targets');
      else if ((!held || activeRotation) && process.env.CATALOGUE_ROTATION_CAPACITY==='full-v2' && coverage.full_day_deficit>0)
        stale.push('full enrichment below both daily and weekly targets');
      else if (!held && coverage.week===0) stale.push('full enrichment stalled for seven days');
    }
  }
  if (process.env.CATALOGUE_INDEPENDENT_HEALTH === 'true' && process.env.VERDICT_CALENDAR_EVENTS === 'igdb-v1') {
    try {
      const {readCalendarHealth} = await import('./lib/calendar-snapshot.mjs');
      const calendar = await readCalendarHealth(sql);
      console.log('Calendar observation '+JSON.stringify(calendar));
      summary.push('', 'Calendar feed age in minutes '+calendar.ageMinutes+', active events '+calendar.active+
        ', observed in latest snapshot '+calendar.observed+', capped '+calendar.capped+'.');
      if (calendar.ageMinutes >= 1440 || !calendar.active)
        console.warn('::warning::Calendar feed is aging or has no eligible events');
    } catch {
      stale.push('Calendar feed missing, invalid, expired or unreadable');
    }
  }
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.join('\n') + '\n');
  if (stale.length) {
    console.error(`::error title=Catalogue maintenance freshness review::Overdue workers: ${stale.join(', ')}`);
    process.exitCode = 1;
  }
} finally {
  await closeDb(sql, 'maintenance-health');
}
