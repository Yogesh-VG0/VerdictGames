import { isFreshSlot, matchesSlot, parseUtcMinute } from '../../ops/maintenance-cron/slots.mjs';

export function upcomingRunMetadata({ AUTOMATIC_SLOT: slot, GITHUB_RUN_ID: run }) {
  if (!slot) return {};
  const at = parseUtcMinute(slot);
  if (!Number.isFinite(at) || !matchesSlot('53 2,8,14,20 * * *', at) || !/^[1-9]\d{0,19}$/.test(run)) {
    throw new Error('Invalid scheduled upcoming receipt identity');
  }
  return { nominal_slot: slot, github_run_id: run };
}

// A scheduler row can be deferred even after a cache upsert when a provider
// budget was exhausted. Match both committed records before announcing the slot.
export async function verifiedUpcomingSlot(sql, id, source, snapshot) {
  const slot = source.nominal_slot;
  const fetched = Date.parse(snapshot.fetchedAt);
  if (!isFreshSlot(slot, fetched) || !Number.isSafeInteger(snapshot.rows) || snapshot.rows <= 0 ||
      !/^[a-f0-9]{64}$/.test(snapshot.payloadSha256)) throw new Error('Invalid scheduled upcoming snapshot');
  const rows = await sql.begin('read only', async tx => {
    await tx`SET LOCAL lock_timeout='250ms'`;
    await tx`SET LOCAL statement_timeout='1200ms'`;
    await tx`SET LOCAL transaction_timeout='4500ms'`;
    return tx`
      SELECT r.status
      FROM public.scheduler_runs r JOIN public.gx_cache c
        ON c.feed_key='discovery:rawg:upcoming:v1' AND c.fetched_at BETWEEN r.started_at AND r.finished_at
      WHERE r.id=${id} AND r.job_name='refresh-upcoming-snapshot'
        AND r.metadata->>'nominal_slot'=${slot} AND r.metadata->>'github_run_id'=${source.github_run_id}
        AND r.metadata->'snapshot_receipt'=${tx.json(snapshot)}::jsonb
        AND floor(extract(epoch from c.fetched_at)*1000)::bigint=${fetched}
        AND encode(sha256(convert_to(c.payload::text,'UTF8')),'hex')=${snapshot.payloadSha256}
        AND jsonb_array_length(c.payload->'results')=${snapshot.rows}
        AND c.payload->'complete'='true'::jsonb LIMIT 2`;
  });
  if (rows.length !== 1 || !['deferred','success'].includes(rows[0].status)) {
    throw new Error('Missing or changed scheduled upcoming receipt');
  }
  return rows[0].status === 'success' ? slot : null;
}
