import { lifecycleLocked, metadataLocked } from '../../src/lib/external/import-metadata.mjs';
import { editionKey } from '../../src/lib/external/catalogue-credits.mjs';
import { reviewedGameMetadata } from '../../src/lib/utils/reviewed-game-metadata.mjs';
import { hasConflictingIgdbIdentity } from '../../src/lib/utils/reviewed-game-metadata.mjs';
import { isLegacySharedSteamListing } from '../../src/lib/utils/steam-identity.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import { igdbEssentialRecord } from '../../src/lib/external/igdb-record.mjs';
import { protectIgdbMilestones } from '../../src/lib/external/catalogue-observation.mjs';
import { runCatalogueWrite } from './guarded-catalogue-write.mjs';
import { hasOptionalMaintenanceFetchCapacity } from './maintenance-provider-budget.mjs';

const fields = 'id,name,slug,game_type,updated_at,platforms.name,ports.name,ports.game_type,ports.platforms.name,genres.name,themes.name,involved_companies.company.name,involved_companies.developer,involved_companies.publisher,first_release_date,game_status.status,release_dates.date,release_dates.date_format.format,release_dates.status.name,websites.url';
const day = value => value instanceof Date ? value.toISOString().slice(0,10) : value;

export function compareMetadata(row, source, now = new Date()) {
  if (!source) return { outcome: 'missing' };
  const review = { outcome: 'review' };
  if (hasConflictingIgdbIdentity(row.steam_app_id,row.igdb_id,row.rawg_id) ||
      isLegacySharedSteamListing(row.slug,row.steam_app_id)) return review;
  if (source.id !== row.igdb_id || source.game_type !== 0 ||
      !Number.isSafeInteger(source.updated_at) || source.updated_at <= 0 ||
      source.updated_at * 1000 > now.getTime() ||
      (row.provider_updated_at && source.updated_at * 1000 < +row.provider_updated_at)) return review;
  const record = igdbEssentialRecord(source, now);
  if (!record || editionKey(record.title) !== editionKey(row.title) ||
      (record.steam_app_id && row.steam_app_id && row.steam_app_id !== record.steam_app_id)) return review;
  // A contested mapping needs an independent, exact Steam cross-link.
  // Never infer ownership from the provider title or from the first row.
  if (row.shared && (!row.cross_claim || !record.steam_app_id ||
      row.steam_app_id !== record.steam_app_id)) return review;
  const patch = {};
  const reviewed = reviewedGameMetadata(row);
  const mismatches = [];
  for (const key of ['developer','publisher']) {
    if (row[key]?.trim() && record[key] && editionKey(row[key]) !== editionKey(record[key]))
      mismatches.push(key);
  }
  for (const key of ['platforms','genres']) {
    if (row[key]?.length && record[key].some(name=>!row[key].includes(name))) mismatches.push(key);
  }
  if (mismatches.length) return {outcome:'review',mismatches};
  for (const key of ['developer','publisher']) {
    if (!row[key]?.trim() && typeof record[key] === 'string' && record[key].trim()) patch[key] = record[key];
  }
  for (const key of ['platforms','genres']) {
    if (!row[key]?.length && record[key].length) patch[key] = record[key];
  }
  // Only exact full launches may graduate automatically. A release date
  // reaching the past is not evidence of launch.
  const release = protectIgdbMilestones(row, record, source);
  if (!['released','full release'].includes(row.release_status) &&
      row.release_date && record.release_date && record.release_date < day(row.release_date) &&
      record.release_status === 'released') return review;
  if (release.release_status === 'released' && release.release_date &&
      (row.release_status !== 'released' || !row.release_date) &&
      source.release_dates?.some(d => d?.date_format?.format === 'YYYYMMDD' &&
        d.status?.name === 'Full Release' && Number.isSafeInteger(d.date) &&
        d.date > 0 && d.date * 1000 <= now.getTime() && day(new Date(d.date * 1000)) === release.release_date)) {
    Object.assign(patch, release);
  }
  // A tag alone is historical evidence. Only explicit current status
  // can fill this gap, and never replace a stored date with a future port.
  const tagged = row.tags?.some(tag => /^early[ _-]access$/i.test(tag));
  if (!row.release_status && tagged && !patch.release_status) {
    if (record.release_status !== 'early_access' ||
        (row.release_date && day(row.release_date) > day(now)) ||
        (record.release_date && row.release_date && record.release_date !== day(row.release_date)) ||
        source.release_dates?.some(d => /^full[ _-]release$/i.test(d.status?.name) &&
          d.date > 0 && d.date * 1000 <= now.getTime())) return review;
    patch.release_status = 'early_access';
  }
  if ((patch.release_status ?? row.release_status) === 'early_access' &&
      record.release_status === 'early_access' && !row.release_date && record.release_date &&
      !source.release_dates?.some(d=>/^full[ _-]release$/i.test(d.status?.name) && d.date*1000<=now.getTime())) {
    patch.release_date = record.release_date;
  }
  const updated = new Date(source.updated_at * 1000);
  if (Object.keys(patch).length && !patch.release_date && record.release_status &&
      row.release_status && record.release_status !== row.release_status) return review;
  if (Object.keys(patch).length) {
    if (metadataLocked(row) || Object.keys(patch).some(key=>Object.hasOwn(reviewed,key)) ||
        (lifecycleLocked(row) && (patch.release_date || patch.release_status))) return review;
    return { outcome:'pending', patch, updated };
  }
  if ((record.release_status && row.release_status && record.release_status !== row.release_status) ||
      (record.release_date && row.release_date && record.release_date !== day(row.release_date))) return review;
  return { outcome: 'current', updated };
}

// Only a unique Steam owner with both existing claims can receive an
// IGDB metadata patch for a disputed ID. This never moves a provider ID.
function independentClaim(sql) {
  return sql`(g.steam_app_id>0 AND EXISTS (
    SELECT FROM public.game_sources s WHERE s.game_id=g.id AND s.source_name='steam'
      AND s.source_game_id=g.steam_app_id::text
    ) AND NOT EXISTS (SELECT FROM public.games rival WHERE rival.id<>g.id
      AND rival.steam_app_id=g.steam_app_id))`;
}

// A previous successful check may be old while a newer pending patch or
// failure is backing off. Selection and coverage must use the same clock.
function dueForRotation(sql) {
  return sql`(due_at IS NULL OR due_at<=now() OR
    (urgent AND outcome IN ('current','patched') AND checked_at<=now()-interval '6 days'))`;
}

async function selectDue(sql) {
  // Reserve at least 308 places for the oldest due rows. Unused priority
  // places spill into rotation. A remap invalidates the old receipt.
  return sql`
    WITH owners AS (
      SELECT id,igdb_id,count(*) OVER (PARTITION BY igdb_id) AS owners
      FROM public.games WHERE igdb_id > 0
    ), due AS (
      SELECT g.id,g.igdb_id,g0.owners>1 AS shared,r.provider_updated_at,coalesce(r.failures,0) AS failures,
        r.attempted_at,coalesce(g.trending OR g.release_date BETWEEN current_date-30 AND current_date+30
          OR g.release_status IN ('early_access','early-access') OR (g.release_status IS NULL AND g.tags && ARRAY['Early Access','early access','early_access','early-access']::text[]),false) AS urgent,
        (coalesce(cardinality(g.platforms),0)=0 OR coalesce(cardinality(g.genres),0)=0 OR
          nullif(trim(g.developer),'') IS NULL OR nullif(trim(g.publisher),'') IS NULL) AS incomplete,
        r.due_at,r.checked_at,r.outcome
      FROM owners g0 JOIN public.games g ON g.id=g0.id
      JOIN public.game_sources m ON m.game_id=g.id AND m.source_name='igdb' AND m.source_game_id=g.igdb_id::text
      LEFT JOIN public.igdb_rotation r ON r.game_id=g.id AND r.provider_id=g.igdb_id
      WHERE g.is_refreshing IS NOT TRUE AND (g0.owners=1 OR ${independentClaim(sql)})
    ), ranked AS (
      SELECT *,row_number() OVER (PARTITION BY outcome ORDER BY attempted_at,id) AS backlog_n,
        row_number() OVER (PARTITION BY incomplete ORDER BY attempted_at NULLS FIRST,id) AS gap_n,
        row_number() OVER (PARTITION BY urgent ORDER BY attempted_at NULLS FIRST,id) AS n
      FROM due WHERE ${dueForRotation(sql)}
    )
    SELECT statement_timestamp()::text AS selected_at,r.*,g.slug,g.rawg_id,
      CASE WHEN r.shared THEN ${independentClaim(sql)} ELSE false END AS cross_claim,g.title,g.release_status,g.release_date,g.tags,g.steam_app_id,g.is_featured_manual,g.is_trending_manual,g.manual_score,
      g.platforms,g.genres,g.developer,g.publisher,g.updated_at::text AS revision
    FROM ranked r JOIN public.games g ON g.id=r.id
    ORDER BY coalesce(outcome='pending' AND backlog_n <= 8,false) DESC, (urgent AND n <= 120) DESC,
      (incomplete AND gap_n <= 64) DESC, attempted_at NULLS FIRST,r.id LIMIT 500`;
}

async function apply(sql, row, patch, updated) {
  let revision;
  const result = await runCatalogueWrite(sql, 'igdb-essential', async (tx, register) => {
    register([row.id],[row.revision,row.igdb_id,patch,updated.toISOString()]);
    const changed = await tx`UPDATE public.games g SET ${tx(patch)}
      WHERE g.id=${row.id} AND g.updated_at=${row.revision}::text::timestamptz
      AND g.igdb_id=${row.igdb_id} AND g.is_refreshing IS NOT TRUE
      AND EXISTS (SELECT FROM public.game_sources WHERE game_id=g.id AND source_name='igdb'
        AND source_game_id=g.igdb_id::text FOR UPDATE)
      AND ((${row.shared} AND g.steam_app_id=${row.steam_app_id} AND ${independentClaim(tx)})
        OR (NOT ${row.shared} AND NOT EXISTS (SELECT FROM public.games other WHERE other.igdb_id=g.igdb_id AND other.id<>g.id)))
      RETURNING g.updated_at::text AS revision`;
    if (changed.count !== 1) throw Error('Metadata ownership or revision changed');
    revision = changed[0].revision;
    if (patch.release_status === 'released' && patch.release_date) {
      await tx`INSERT INTO public.igdb_release_transition
        (game_id,provider_id,previous_status,previous_date,full_release,provider_updated_at)
        VALUES (${row.id},${row.igdb_id},${row.release_status},${day(row.release_date)},
          ${patch.release_date},${updated}) ON CONFLICT DO NOTHING`;
    }
    return 1;
  });
  if (result !== 1 || !revision) throw Error('Metadata commit unconfirmed');
  return revision;
}

async function checkpoint(sql, receipts) {
  // Network calls run outside transactions. Only credit the exact revision and
  // unique source owner sampled, even when another run finishes out of order.
  const written = await sql`
    INSERT INTO public.igdb_rotation AS old
      (game_id,provider_id,attempted_at,checked_at,provider_updated_at,outcome,failures,due_at)
    SELECT t.id,t.provider,t.selected,CASE WHEN t.valid THEN now() END,t.updated,t.result,t.failures,
      now()+t.days*interval '1 day'
    FROM jsonb_to_recordset(${sql.json(receipts)}::jsonb)
      AS t(id uuid,provider int,cross_app int,revision timestamptz,selected timestamptz,valid boolean,updated timestamptz,result text,failures int,days int)
    JOIN public.games g ON g.id=t.id AND g.igdb_id=t.provider
    WHERE g.updated_at=t.revision AND g.is_refreshing IS NOT TRUE
      AND EXISTS (SELECT FROM public.game_sources m WHERE m.game_id=g.id
        AND m.source_name='igdb' AND m.source_game_id=t.provider::text)
      AND ((t.cross_app=g.steam_app_id AND ${independentClaim(sql)}) OR
        t.cross_app IS NULL AND NOT EXISTS (SELECT FROM public.games other WHERE other.igdb_id=t.provider AND other.id<>t.id))
    ON CONFLICT (game_id) DO UPDATE SET provider_id=excluded.provider_id,
      attempted_at=excluded.attempted_at, outcome=excluded.outcome,
      checked_at=coalesce(excluded.checked_at,CASE WHEN old.provider_id=excluded.provider_id THEN old.checked_at END),
      provider_updated_at=coalesce(excluded.provider_updated_at,CASE WHEN old.provider_id=excluded.provider_id THEN old.provider_updated_at END),
      failures=excluded.failures,due_at=excluded.due_at
    WHERE old.attempted_at < excluded.attempted_at
      AND (old.provider_id<>excluded.provider_id OR old.provider_updated_at IS NULL
        OR excluded.provider_updated_at IS NULL OR old.provider_updated_at<=excluded.provider_updated_at)
    RETURNING game_id`;
  return new Set(written.map(row => row.game_id));
}

// Keep the same SQL admission, repair cap and five-request ceiling. A run
// interrupted after one request must still reach the oldest ordinary rows.
// SQL already orders each lane by age and caps its priority membership.
export function interleaveRotation(rows) {
  const pending=[], urgent=[], gaps=[], oldest=[];
  for (const row of rows) {
    if (row.outcome==='pending' && row.backlog_n<=8) pending.push(row);
    else if (row.urgent && row.n<=120) urgent.push(row);
    else if (row.incomplete && row.gap_n<=64) gaps.push(row);
    else oldest.push(row);
  }
  const result=[];
  while (result.length<rows.length) {
    const end=result.length+100;
    result.push(...pending.splice(0,8), ...urgent.splice(0,24), ...gaps.splice(0,13));
    for (const lane of [oldest,urgent,gaps]) result.push(...lane.splice(0,end-result.length));
  }
  return result;
}

export async function rotateMetadata(sql, query, { pause = sleep, repair = false } = {}) {
  const rows = interleaveRotation(await selectDue(sql));
  const stats = { requests:0, current:0, patched:0, pending:0, review:0, missing:0, unavailable:0, deferred:0, superseded:0 };
  for (let i=0; i<rows.length; i+=100) {
    if (!hasOptionalMaintenanceFetchCapacity('https://api.igdb.com', 2)) {
      stats.deferred = rows.length-i;
      break;
    }
    const batch = rows.slice(i,i+100);
    const ids = new Set(batch.map(row => row.igdb_id));
    const byId = new Map();
    await pause(300);
    stats.requests++;
    let response;
    try {
      response = await query('games','fields '+fields+'; where id = ('+[...ids].join(',')+'); limit 100;');
    } catch {
      // Checkpoint the attempted slice before surfacing the provider failure.
      // Otherwise repeated timeouts can permanently pin the oldest batch.
      response = null;
    }
    let outage = !Array.isArray(response) || !response.length || response.length > batch.length;
    if (!outage) for (const game of response) {
      if (!ids.has(game?.id) || byId.has(game.id)) { outage=true; break; }
      byId.set(game.id, game);
    }
    const receipts = [];
    for (const row of batch) {
      let comparison;
      try {
        comparison = outage ? { outcome:'unavailable' } : compareMetadata(row, byId.get(row.igdb_id));
      } catch {
        comparison = { outcome:'review' };
      }
      if (comparison.mismatches) {
        const totals = stats.mismatches ??= {};
        for (const key of comparison.mismatches) totals[key]=(totals[key] ?? 0)+1;
      }
      let result = comparison.outcome;
      let revision = row.revision;
      if (repair && result === 'pending' && stats.patched < 8) {
        revision = await apply(sql,row,comparison.patch,comparison.updated);
        result = 'patched';
      }
      stats[result]++;
      const valid = result === 'current' || result === 'patched';
      const failures = valid || result === 'pending' ? 0 : Math.min(6,row.failures+1);
      receipts.push({ id:row.id,revision,selected:row.selected_at,provider:row.igdb_id,cross_app:row.shared?row.steam_app_id:null,valid,updated:comparison.updated?.toISOString() ?? null,
        result,failures,days:valid ? (row.urgent ? 6 : 28) : Math.min(30,2**Math.max(0,failures-1)) });
    }
    const recorded = await checkpoint(sql,receipts);
    for (const receipt of receipts) {
      if (recorded.has(receipt.id)) continue;
      stats.superseded++;
      if (receipt.result === 'current') stats.current--;
    }
    if (outage) {
      stats.deferred = rows.length-i-batch.length;
      break;
    }
  }
  const [coverage] = await sql`
    WITH inventory AS (
      SELECT g.id,g.igdb_id,g.steam_app_id,
        (coalesce(cardinality(g.platforms),0)=0 OR coalesce(cardinality(g.genres),0)=0 OR
          nullif(trim(g.developer),'') IS NULL OR nullif(trim(g.publisher),'') IS NULL) AS incomplete,
        count(*) OVER (PARTITION BY g.igdb_id) AS owners,
        coalesce(g.trending OR g.release_date BETWEEN current_date-30 AND current_date+30
          OR g.release_status IN ('early_access','early-access') OR (g.release_status IS NULL AND g.tags && ARRAY['Early Access','early access','early_access','early-access']::text[]),false) AS urgent
      FROM public.games g
    ), state AS (
      SELECT i.*,r.outcome,r.checked_at,r.attempted_at,r.due_at,
        ((i.owners=1 OR ${independentClaim(sql)}) AND i.igdb_id>0 AND m.game_id IS NOT NULL) AS eligible
      FROM inventory i JOIN public.games g ON g.id=i.id
      LEFT JOIN public.game_sources m ON m.game_id=i.id AND m.source_name='igdb' AND m.source_game_id=i.igdb_id::text
      LEFT JOIN public.igdb_rotation r ON r.game_id=i.id AND r.provider_id=i.igdb_id
    )
    SELECT count(*)::int AS total,count(*) FILTER (WHERE eligible)::int AS eligible,
      count(*) FILTER (WHERE eligible AND urgent)::int AS priority,
      count(*) FILTER (WHERE incomplete)::int AS incomplete,
      count(*) FILTER (WHERE eligible AND incomplete)::int AS incomplete_eligible,
      count(*) FILTER (WHERE igdb_id>0 AND owners>1)::int AS shared_rows,
      count(DISTINCT igdb_id) FILTER (WHERE igdb_id>0 AND owners>1)::int AS shared_groups,
      count(*) FILTER (WHERE eligible AND outcome IN ('current','patched')
        AND checked_at BETWEEN now()-CASE WHEN urgent THEN interval '7 days' ELSE interval '30 days' END AND now())::int AS compared,
      count(*) FILTER (WHERE eligible AND attempted_at IS NULL)::int AS never_attempted,
      count(*) FILTER (WHERE eligible AND ${dueForRotation(sql)})::int AS due,
      count(*) FILTER (WHERE eligible AND outcome='unavailable')::int AS unavailable,
      floor(extract(epoch FROM now()-min(attempted_at) FILTER (WHERE eligible AND attempted_at<=now()))/3600)::int AS oldest_attempt_hours,
      count(*) FILTER (WHERE eligible AND checked_at IS NULL)::int AS never_checked,
      count(*) FILTER (WHERE eligible AND outcome='pending')::int AS pending,
      count(*) FILTER (WHERE eligible AND outcome IN ('review','missing','unavailable'))::int AS unresolved,
      floor(extract(epoch FROM now()-min(checked_at) FILTER (WHERE eligible AND checked_at<=now()))/3600)::int AS oldest_hours
    FROM state`;
  return { ...stats, coverage: { ...coverage, unverified:coverage.total-coverage.eligible,
    overdue:coverage.eligible-coverage.compared } };
}
