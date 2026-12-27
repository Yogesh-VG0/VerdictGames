import { ownedRotationCandidate } from './vercel-rotation-source.mjs';
import { hasOptionalMaintenanceFetchCapacity } from './maintenance-provider-budget.mjs';

// Use the same daily health snapshot during a publication hold. A suspended
// writer must not turn a stale catalogue into a passing freshness report.
export async function measureEnrichment(tx) {
  // Resolve the migration once. Serializing each entire due-state row for
  // two window sorts can exceed the health transaction's statement limit.
  const [schema] = await tx`
    SELECT count(*)::int AS present,
      count(*) FILTER (WHERE a.atttypid=expected.kind)::int AS compatible
    FROM pg_catalog.pg_attribute a
    JOIN (VALUES ('compact_at','timestamptz'::regtype),('gallery_at','timestamptz'::regtype),
      ('gallery_igdb_id','bigint'::regtype),('listing_at','timestamptz'::regtype),
      ('listing_app_id','bigint'::regtype)) expected(name,kind) ON a.attname=expected.name
    WHERE a.attrelid='public.maintenance_item_due_state'::regclass AND NOT a.attisdropped`;
  if (![0,5].includes(schema?.present) || schema.compatible!==schema.present)
    throw Error('Incomplete compact observation schema');
  // One repeatable-read snapshot, eight disjoint ranges of the covering
  // index. Ownership must be checked globally, including outside this range.
  const row = {};
  // Pipeline the disjoint reads on the one reserved transaction connection.
  // PostgreSQL still executes each statement serially under its own deadline.
  const parts = await Promise.all([0, 2, 4, 6, 8, 10, 12, 14].map(async first => {
    const lower = first.toString(16) + '0000000-0000-0000-0000-000000000000';
    const upper = (first+1).toString(16) + 'fffffff-ffff-ffff-ffff-ffffffffffff';
    const observations = schema.present===5 ? tx`
        SELECT g.last_enriched_at, g.igdb_id, g.steam_app_id,
          CASE WHEN g.igdb_id>0 AND s.gallery_at IS NOT NULL AND s.gallery_igdb_id=g.igdb_id
            THEN CASE WHEN NOT EXISTS (SELECT 1 FROM public.games other
              WHERE other.igdb_id=g.igdb_id AND other.id<>g.id) THEN s.gallery_at END END AS gallery,
          CASE WHEN g.steam_app_id>0 AND s.listing_at IS NOT NULL AND s.listing_app_id=g.steam_app_id
            THEN CASE WHEN NOT EXISTS (SELECT 1 FROM public.games other
              WHERE other.steam_app_id=g.steam_app_id AND other.id<>g.id) THEN s.listing_at END END AS listing,
          s.compact_at AS compact
        FROM public.games g LEFT JOIN public.maintenance_item_due_state s ON s.game_id=g.id AND s.job='re-enrich'`
      : tx`
        SELECT g.last_enriched_at, g.igdb_id, g.steam_app_id,
          NULL::timestamptz AS gallery, NULL::timestamptz AS listing, NULL::timestamptz AS compact
        FROM public.games g`;
    const [part] = await tx`
      WITH observations AS MATERIALIZED (
        ${observations} WHERE g.id BETWEEN ${lower}::uuid AND ${upper}::uuid
      ), combined AS (
        SELECT *, greatest(CASE WHEN compact<=now() THEN compact END,
          CASE WHEN last_enriched_at<=now() THEN last_enriched_at END) AS core
        FROM observations
      ), coverage AS (
        -- LEAST ignores NULL in PostgreSQL. Explicitly reject missing applicable fields.
        -- The due-state PK (job,game_id) ensures exactly one row per game.
        SELECT *, CASE WHEN core IS NOT NULL
            AND (coalesce(igdb_id,0)<=0 OR gallery<=now())
            AND (coalesce(steam_app_id,0)<=0 OR listing<=now())
          THEN least(core,gallery,listing) END AS covered_at
        FROM combined
      )
      SELECT count(*)::int AS total,
        count(*) FILTER (WHERE covered_at>=now()-interval '7 days')::int AS field_week,
        count(*) FILTER (WHERE covered_at>=now()-interval '45 days')::int AS field_fresh,
        count(*) FILTER (WHERE covered_at IS NULL)::int AS field_unknown,
        floor(extract(epoch FROM (now()-min(covered_at)))/3600)::int AS field_oldest_hours,
        count(*) FILTER (WHERE last_enriched_at > now()-interval '24 hours' AND last_enriched_at<=now())::int AS full_day,
        count(*) FILTER (WHERE last_enriched_at BETWEEN now()-interval '7 days' AND now())::int AS week,
        count(*) FILTER (WHERE last_enriched_at BETWEEN now()-interval '45 days' AND now())::int AS fresh,
        count(*) FILTER (WHERE last_enriched_at IS NULL OR last_enriched_at>now())::int AS unknown,
        count(*) FILTER (WHERE last_enriched_at < now()-interval '90 days')::int AS ancient,
        floor(extract(epoch FROM (now()-min(last_enriched_at) FILTER (WHERE last_enriched_at<=now())))/3600)::int AS oldest_hours,
        count(*) FILTER (WHERE igdb_id>0)::int AS gallery_scope,
        count(*) FILTER (WHERE steam_app_id>0)::int AS listing_scope,
        count(*) FILTER (WHERE gallery BETWEEN now()-interval '45 days' AND now())::int AS gallery_fresh,
        count(*) FILTER (WHERE listing BETWEEN now()-interval '45 days' AND now())::int AS listing_fresh,
        floor(extract(epoch FROM (now()-min(gallery) FILTER (WHERE gallery<=now())))/3600)::int AS gallery_oldest_hours,
        floor(extract(epoch FROM (now()-min(listing) FILTER (WHERE listing<=now())))/3600)::int AS listing_oldest_hours,
        count(*) FILTER (WHERE compact BETWEEN now()-interval '7 days' AND now())::int AS compact_week,
        count(*) FILTER (WHERE compact BETWEEN now()-interval '45 days' AND now())::int AS compact_fresh,
        count(*) FILTER (WHERE core>=now()-interval '45 days')::int AS core_fresh
      FROM coverage`;
    return part;
  }));
  for (const part of parts) {
    for (const [key,value] of Object.entries(part)) {
      if (key.endsWith('oldest_hours')) {
        row[key] = value === null ? row[key] ?? null : Math.max(row[key] ?? 0, value);
      } else {
        row[key] = (row[key] ?? 0) + value;
      }
    }
  }
  return enrichmentReport(row);
}

export async function inspectCoverageSnapshot(sql) {
  try {
    return await sql.begin('isolation level repeatable read read only', async tx => {
      await tx`SELECT set_config('lock_timeout','250ms',true),
        set_config('statement_timeout','1200ms',true),
        set_config('transaction_timeout','4500ms',true)`;
      return measureEnrichment(tx);
    });
  } catch (error) {
    if (!['57014','25P04'].includes(error?.code)) throw error;
    return null;
  }
}

// A game timestamp alone cannot prove a scheduled refresh. Keep this snapshot
// independent of both the slot receipts and the more expensive field audit.
// A later retry may move the live due state, so inspect the sealed checkpoint.
export async function inspectRotationJournal(sql) {
  return sql.begin('isolation level repeatable read read only', async tx => {
    await tx`SELECT set_config('lock_timeout','200ms',true),
      set_config('statement_timeout','1200ms',true),set_config('transaction_timeout','4500ms',true)`;
    const [row] = await tx`
      WITH verified AS (
        SELECT g.id, g.last_enriched_at AS observed
        FROM catalogue_mutation.rotation_undo j
        JOIN public.games g ON g.id=j.game_id
        WHERE j.lease BETWEEN now()-interval '45 days 10 minutes' AND now()
          AND j.reverted_at IS NULL AND j.due_after->>'job'='re-enrich'
          AND j.due_after->>'game_id'=j.game_id::text AND j.due_after->>'failures'='0'
          AND j.identity_keys=jsonb_build_array(g.slug,g.rawg_id,g.igdb_id,g.steam_app_id)
          AND j.prior ? 'last_enriched_at'
          AND (j.prior->>'last_enriched_at')::timestamptz IS DISTINCT FROM g.last_enriched_at
          AND (j.applied->>'last_enriched_at')::timestamptz=g.last_enriched_at
          AND g.last_enriched_at BETWEEN j.lease AND now()
          AND g.last_enriched_at>=now()-interval '45 days'
          AND NOT EXISTS (SELECT FROM catalogue_mutation.scoped_withdrawal w WHERE w.game_id=g.id)
        GROUP BY g.id, g.last_enriched_at
      )
      SELECT (SELECT jsonb_build_object(
          'entries',count(*),
          'leases24h',count(*) FILTER (WHERE lease>now()-interval '24 hours' AND lease<=now()),
          'leases7d',count(*) FILTER (WHERE lease>now()-interval '7 days' AND lease<=now()),
          'games7d',count(DISTINCT game_id) FILTER (WHERE lease>now()-interval '7 days' AND lease<=now()),
          'unsealed',count(*) FILTER (WHERE reverted_at IS NULL AND due_after IS NULL AND lease<now()-interval '1 hour'))
          FROM catalogue_mutation.rotation_undo) AS storage,
        array_agg(greatest(1,ceil(extract(epoch FROM
          (observed + interval '1080 hours' - now())) / 86400)::int)) AS expiry_days,
        count(*)::int AS fresh,
        count(*) FILTER (WHERE observed>now()-interval '24 hours')::int AS day,
        count(*) FILTER (WHERE observed>=now()-interval '7 days')::int AS week,
        count(*) FILTER (WHERE observed<=now()-interval '44 days')::int AS expiring_day,
        count(*) FILTER (WHERE observed<=now()-interval '38 days')::int AS expiring_week,
        pg_total_relation_size('catalogue_mutation.rotation_undo')::int AS journal_bytes
      FROM verified`;
    const { expiry_days, storage, ...counts } = row;
    const expiring = Array(45).fill(0);
    for (const day of expiry_days ?? []) {
      if (!Number.isInteger(day) || day < 1 || day > 45) throw Error('Invalid expiry day');
      expiring[day-1]++;
    }
    if ((expiry_days ?? []).length !== counts.fresh)
      throw Error('Incomplete journal expiry inventory');
    // Keep the proof and full denominator on one snapshot. A catalogue count
    // can dominate the proof query's statement budget on a cold database.
    // Never return partial coverage if either statement fails.
    const [{ total }] = await tx`SELECT count(id)::int AS total FROM public.games`;
    const report = journalReport({ ...counts, total, expiring, unsealed:storage?.unsealed });
    // Count work by lease time, including reversals and incomplete attempts.
    // Only the verified observation query above can establish freshness.
    const {leases7d, games7d} = storage;
    if (![leases7d,games7d].every(n=>Number.isSafeInteger(n) && n>=0) ||
        leases7d>storage.entries || leases7d<storage.leases24h || games7d>leases7d ||
        (leases7d>0 && games7d===0)) throw Error('Invalid weekly lease inventory');
    const weeklyLeases={total:leases7d,distinct:games7d,repeated:leases7d-games7d};
    return { ...report, weeklyLeases, storage:journalRunway(report, storage) };
  });
}

// Physical allocations include indexes, TOAST, pages awaiting reuse and
// reverted leases. They are not evidence of distinct completed refreshes.
// Stress one maintenance cycle at the larger of observed and target volume.
export function journalRunway(report, { entries, leases24h }) {
  const { journal_bytes:bytes, journal_limit:limit, unsealed, fresh, required_per_day:required } = report;
  if (![entries, leases24h, bytes, limit, unsealed, fresh, required].every(n => Number.isSafeInteger(n) && n >= 0)
      || entries < leases24h || entries < fresh + unsealed || !limit || !required || (entries && !bytes))
    throw Error('Invalid journal storage inventory');
  const remaining = Math.max(0, limit - bytes);
  const daily = Math.max(220, required, leases24h);
  const perEntry = entries ? Math.ceil(bytes / entries) : null;
  const days = !remaining ? 0 : perEntry ? Math.floor(remaining / perEntry / daily) : null;
  return { entries, leases24h, remaining, daily, perEntry, days };
}

export function journalReport(row) {
  const {total, fresh, day, week, expiring_day, expiring_week, journal_bytes, unsealed} = row;
  if (![total, fresh, day, week, expiring_day, expiring_week, journal_bytes, unsealed]
      .every(n => Number.isSafeInteger(n) && n >= 0) ||
      !total || day > week || week + expiring_week > fresh || fresh > total || expiring_day > expiring_week)
    throw Error('Invalid rotation journal coverage');
  const required = Math.ceil(total / 45);
  return {
    ...row,
    required_per_day: required,
    daily_shortfall: Math.max(0, required - day),
    unproven: total - fresh,
    // An optimistic lower bound at the observed pace. Existing games will
    // age out, and repeats and unreachable identities can extend this.
    days_at_weekly_pace: week ? Math.ceil((total - fresh) * 7 / week) : null,
    journal_limit: 32 * 1024 * 1024,
  };
}

// Optimistic envelope, never a completion promise. Existing observations
// expire on their actual day. New distinct work can survive to day 45.
// No credit for repeats, partial passes, or hypothetical identity fixes.
export function rotationOutlook(journal, reach, { weekly = journal.week, growth = 0 } = {}) {
  const { total, fresh, expiring } = journalReport(journal);
  const eligible = reach?.total === total ? reach.eligible : null;
  if (![eligible ?? total, weekly, growth].every(n => Number.isSafeInteger(n) && n >= 0)
    || (eligible !== null && eligible > total) || !Array.isArray(expiring) || expiring.length !== 45
    || expiring.some(n => !Number.isSafeInteger(n) || n < 0)
    || expiring.reduce((a,b) => a+b,0) !== fresh
    || expiring[0] !== journal.expiring_day
    || expiring.slice(0,7).reduce((a,b) => a+b,0) !== journal.expiring_week)
    throw Error('Invalid rotation forecast inputs');
  let retained = fresh;
  const horizon = expiring.map((expires, i) => {
    retained -= expires;
    const days = i + 1;
    const additions = Math.ceil(days * growth / 7);
    const population = total + additions;
    // A now-blocked game may still carry earlier proof until it expires.
    const ceiling = Math.min(population, retained + Math.min(
      (eligible ?? total) + additions, Math.floor(days * weekly / 7)));
    return { days, population, expires, ceiling, gap: population - ceiling };
  });
  const required = Math.ceil(horizon[44].population / 45);
  return { required, blocked: eligible === null ? null : total - eligible, horizon };
}

// Stress the two currently scheduled storefront admission opportunities.
// A daily cohort is distinct within that day only. Reusing it across days
// consumes capacity without extending coverage to another game.
export function rotationGrowthStress(journal, reach) {
  const growth = 14;
  const weekly = rotationOutlook(journal, reach, { growth });
  const daily = rotationOutlook(journal, reach, { growth, weekly: journal.day * 7 });
  const population = weekly.horizon[44].population;
  const margin = journal.day * 45 - population;
  return {
    admissionsPerDay: growth / 7,
    population,
    required: weekly.required,
    weeklyPaceGap: weekly.horizon[44].gap,
    dailyPaceGap: daily.horizon[44].gap,
    identityFloor: weekly.blocked,
    capacityShortfall: Math.max(0, -margin),
    repeatAllowance: Math.max(0, margin),
  };
}

// Separate games waiting for a turn from records no turn can reach. Without
// this split the permanently ineligible tail looks like missing throughput.
export async function rotationReach(sql) {
  try {
    return await sql.begin('read only', async tx => {
      await tx`SELECT set_config('lock_timeout','250ms',true),
        set_config('statement_timeout','1200ms',true),set_config('transaction_timeout','4500ms',true)`;
      const [row] = await tx`
        WITH identities AS MATERIALIZED (
          SELECT id, last_enriched_at, is_adult, rawg_id, igdb_id, steam_app_id
          FROM public.games
        ), claims AS MATERIALIZED (
          SELECT game_id, source_name, source_game_id FROM public.game_sources
          WHERE source_name IN ('rawg','igdb','steam')
        ), scope AS MATERIALIZED (
          SELECT g.last_enriched_at AS at, coalesce(s.failures,0) AS failures,
            g.is_adult IS DISTINCT FROM false OR EXISTS (
              SELECT FROM catalogue_mutation.scoped_withdrawal w WHERE w.game_id=g.id) AS unsafe,
            coalesce(g.rawg_id,0)<=0 AS missing_rawg,
            coalesce(g.igdb_id,0)<=0 AS missing_igdb,
            g.rawg_id IS NULL AND g.igdb_id>0 AND g.steam_app_id>0 AND
              i.game_id IS NOT NULL AND t.game_id IS NOT NULL AS paired,
            coalesce(g.rawg_id,0)<=0 OR coalesce(g.igdb_id,0)<=0 AS unmapped,
            r.game_id IS NULL OR i.game_id IS NULL OR
              (g.steam_app_id IS NOT NULL AND (g.steam_app_id<=0 OR t.game_id IS NULL)) AS unclaimed,
            (g.rawg_id IN (SELECT rawg_id FROM identities GROUP BY rawg_id HAVING count(*)>1)
              OR g.igdb_id IN (SELECT igdb_id FROM identities GROUP BY igdb_id HAVING count(*)>1)
              OR g.steam_app_id IN (SELECT steam_app_id FROM identities GROUP BY steam_app_id HAVING count(*)>1)
            ) IS TRUE AS shared
          FROM identities g
          LEFT JOIN claims r ON r.source_name='rawg' AND r.source_game_id=g.rawg_id::text AND r.game_id=g.id
          LEFT JOIN claims i ON i.source_name='igdb' AND i.source_game_id=g.igdb_id::text AND i.game_id=g.id
          LEFT JOIN claims t ON t.source_name='steam' AND t.source_game_id=g.steam_app_id::text AND t.game_id=g.id
          LEFT JOIN public.maintenance_item_due_state s ON s.game_id=g.id AND s.job='re-enrich'
        )
        SELECT count(*)::int AS total, count(*) FILTER (WHERE unsafe)::int AS unsafe,
          count(*) FILTER (WHERE NOT unsafe AND missing_rawg AND NOT missing_igdb)::int AS rawg_only,
          count(*) FILTER (WHERE NOT unsafe AND missing_igdb AND NOT missing_rawg)::int AS igdb_only,
          count(*) FILTER (WHERE NOT unsafe AND missing_rawg AND missing_igdb)::int AS missing_both,
          count(*) FILTER (WHERE NOT unsafe AND paired AND NOT shared)::int AS paired_without_rawg,
          count(*) FILTER (WHERE NOT unsafe AND unmapped)::int AS unmapped,
          count(*) FILTER (WHERE NOT unsafe AND NOT unmapped AND unclaimed)::int AS unclaimed,
          count(*) FILTER (WHERE NOT (unsafe OR unmapped OR unclaimed) AND shared)::int AS shared,
          count(*) FILTER (WHERE NOT (unsafe OR unmapped OR unclaimed OR shared))::int AS eligible,
          count(*) FILTER (WHERE NOT (unsafe OR unmapped OR unclaimed OR shared) AND failures=0
            AND (at IS NULL OR at>now() OR at<now()-interval '45 days'))::int AS waiting,
          count(*) FILTER (WHERE NOT (unsafe OR unmapped OR unclaimed OR shared) AND failures>0)::int AS rejected,
          floor(extract(epoch FROM now()-min(at) FILTER (WHERE NOT (unsafe OR unmapped OR unclaimed OR shared)
            AND failures=0 AND at<now()-interval '45 days'))/3600)::int AS oldest_waiting_hours
        FROM scope`;
      return row;
    });
  } catch (error) {
    if (!['57014','25P04'].includes(error?.code)) throw error;
    return null;
  }
}

export function enrichmentReport(row) {
  const { total, week, fresh, unknown, ancient, oldest_hours } = row;
  if (row.full_day>week || ![total,row.full_day,week,fresh,unknown,ancient].every(n => Number.isSafeInteger(n) && n>=0)
    || !total || week>fresh || fresh+unknown+ancient>total
    || (total===unknown ? oldest_hours!==null : !Number.isSafeInteger(oldest_hours) || oldest_hours<0))
    throw Error('Invalid catalogue enrichment coverage');
  const {field_week,field_fresh,field_unknown,field_oldest_hours}=row;
  if (![field_week,field_fresh,field_unknown].every(n=>Number.isSafeInteger(n) && n>=0)
    || field_week>field_fresh || field_fresh+field_unknown>total
    || (field_unknown===total ? field_oldest_hours!==null : !Number.isSafeInteger(field_oldest_hours) || field_oldest_hours<0))
    throw Error('Invalid field coverage');
  return { ...row, field_backlog:total-field_fresh,
    field_week_deficit:Math.max(0,Math.ceil(total*7/45)-field_week),
    full_day_deficit:Math.max(0,Math.ceil(total/45)-row.full_day),
    backlog:total-fresh, required_per_day:Math.ceil(total/45),
    distinct_week_floor:Math.ceil(total*7/45),
    below_pace:week*45<total*7 && fresh<total };
}

// Games without a checkpoint must enter rotation before the coverage
// deadline. An impossible future observation is unknown, never a reason
// to postpone collection. A durable retry or future checkpoint wins.
export function rotationDueAt(sql, admitted, scoped = false) {
  // In full-only rotation an elapsed successful checkpoint may represent a
  // compact pass. Rank these games by the last full observation, not the
  // compact deadline. Keep failed attempts in retry order so repeatedly
  // rejected identities cannot monopolize the oldest part of each batch.
  const checkpoint = scoped && admitted?.fullOnly === true
    ? sql`CASE WHEN s.failures = 0 AND s.next_attempt_at <= now()
        THEN NULL ELSE s.next_attempt_at END`
    : sql`s.next_attempt_at`;
  return sql`coalesce(${checkpoint},
    CASE WHEN g.last_enriched_at<=now() THEN g.last_enriched_at +
      CASE WHEN ${!!admitted} THEN interval '42 days' ELSE interval '45 days' END END,
    '-infinity'::timestamptz)`;
}

// A scoped candidate already owns both RAWG and IGDB mappings. In that
// cohort neither window can affect eligibility or order. Drop the duplicate
// IGDB join and use the oldest-due top N directly. Keep the unscoped
// mapping repair path unchanged.
export function deepRotationCandidates(sql, { excluded, priority, slots, lockCutoff, admitted }) {
  const scoped = excluded.length > 0;
  const ownerCheck = ownedRotationCandidate(sql, scoped);
  const mapping = scoped ? sql`` : sql`LEFT JOIN public.game_sources m
      ON m.game_id=g.id AND m.source_name='igdb' AND m.source_game_id=g.igdb_id::text`;
  const order = scoped ? sql`
    SELECT id,title,igdb_id,rawg_id,steam_app_id,last_enriched_at,last_enriched_at::text AS queued_enriched_at,unmapped,steam_overdue FROM due
    WHERE due_at<=now() ORDER BY due_at,id LIMIT ${slots}` : sql`
    , ranked AS (
      SELECT *, row_number() OVER (PARTITION BY needs_rawg ORDER BY due_at,id) AS n,
        row_number() OVER (PARTITION BY unmapped ORDER BY due_at,id) AS by_mapping FROM due WHERE due_at<=now()
    )
    SELECT id,title,igdb_id,last_enriched_at,unmapped FROM (SELECT id,title,igdb_id,last_enriched_at,unmapped,due_at FROM ranked
    WHERE NOT ${!!admitted} OR NOT unmapped OR by_mapping <= 2
    ORDER BY (needs_rawg AND n<=${Math.floor(slots/2)}) DESC, due_at,id LIMIT ${slots}) picked ORDER BY due_at,id`;
  return sql`
    WITH due AS (
      SELECT g.id,g.title,g.igdb_id,g.rawg_id,g.steam_app_id,g.last_enriched_at, (g.rawg_id IS NULL OR g.rawg_id<=0) AS unmapped,
        ${rotationDueAt(sql, admitted, scoped)} AS due_at,
        ${scoped ? sql`(g.steam_app_id>0 AND g.score_source='steam'
          AND g.steam_total_count=g.review_count AND g.review_count>0
          AND g.steam_positive_count BETWEEN 0 AND g.steam_total_count
          AND g.last_enriched_at<now()-interval '45 days'
          AND g.players_updated_at BETWEEN now()-interval '24 hours' AND now()
          AND g.current_players>0) IS TRUE` : sql`false`} AS steam_overdue,
        ${scoped ? sql`false` : sql`(m.game_id IS NULL AND g.rawg_id > 0) IS TRUE`} AS needs_rawg
      FROM public.games g
      ${mapping}
      LEFT JOIN public.maintenance_item_due_state s ON s.game_id=g.id AND s.job='re-enrich'
      WHERE g.id <> ALL(${priority.map(game => game.id).concat(excluded)}::uuid[])
        AND (NOT ${!!excluded.length} OR (g.is_adult IS FALSE AND g.rawg_id>0 AND g.igdb_id>0))
        ${ownerCheck}
        AND (NOT ${!!admitted} OR g.last_enriched_at IS NULL OR g.last_enriched_at>now()
          OR g.last_enriched_at<=now()-interval '42 days')
        AND (g.is_refreshing IS DISTINCT FROM true OR g.refresh_started_at < ${lockCutoff} OR g.refresh_started_at IS NULL)
    ) ${order}`;
}

// One urgent record, then one rotating record, preserving each queue's order.
// Interrupted runs must reach the oldest eligible game before all priority slots.
export function interleaveRefresh(priority, rotating) {
  const result=[];
  for (let i=0; i<Math.max(priority.length, rotating.length); i++) {
    if (i<priority.length) result.push({...priority[i],dueDays:1});
    if (i<rotating.length) result.push({...rotating[i],dueDays:45});
  }
  return result;
}

export function admitsFullRefresh(attempts, capacity=hasOptionalMaintenanceFetchCapacity) {
  // Reserve headroom for search, detail, screenshots and stores including
  // retries before locking a game or recording a failure against its identity.
  return Number.isSafeInteger(attempts) && attempts>0 && capacity('https://api.rawg.io',4*attempts);
}

// A full lookup may no longer fit while later exact-ID compact reads still do.
// Never skip a provider guard unless this game already has its exact batch result.
export function refreshAdmission({compact, observationsOnly=false, rotationEvidence, igdbId, attempts, expired},
  capacity=hasOptionalMaintenanceFetchCapacity) {
  const rotating=rotationEvidence instanceof Map;
  if (!rotating) return admitsFullRefresh(attempts,capacity) ? 'run' : 'stop';
  if (expired || !Number.isSafeInteger(attempts) || attempts<1 ||
      !capacity('https://store.steampowered.com',4) ||
      !capacity('https://api.rawg.io',attempts)) return 'stop';
  // Mapped observation-only runs require RAWG detail and store links.
  // Reserve all retries for both. Legacy paths still need four endpoints.
  const mapped = Number.isSafeInteger(Number(igdbId)) && Number(igdbId)>0;
  if (!compact && !(observationsOnly && mapped
    ? capacity('https://api.rawg.io',2*attempts)
    : admitsFullRefresh(attempts,capacity))) return 'deferFull';
  const id=Number(igdbId);
  if (!(Number.isSafeInteger(id) && id>0 && rotationEvidence.get(id)?.id===id) &&
      !capacity('https://api.igdb.com',30)) return 'deferIgdb';
  return 'run';
}
