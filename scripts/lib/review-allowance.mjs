// Charge a full reservation even if a runner crashes before writing stats.
// 22 automatic slots. Includes space for protocol framing and control queries.
export function allowance(now=Date.now()) {
  const early=now<Date.parse('2027-01-12T00:00:00Z');
  return early?{cap:4,reserve:100000,daily:2200000}:{cap:10,reserve:160000,daily:3520000};
}

export async function reviewReservation(sql,now=Date.now()) {
  const {reserve,daily}=allowance(now);
  const [row]=await sql`SELECT coalesce(sum((metadata->>'review_reserved')::int),0)::int AS charged,
    (SELECT metadata->'shard' FROM (
       SELECT metadata,status,finished_at,started_at FROM public.scheduler_runs
       WHERE job_name='refresh-steam-reviews' ORDER BY started_at DESC LIMIT 16
     ) recent WHERE status IN ('success','deferred') AND finished_at IS NOT NULL
       AND metadata ? 'review_reserved' AND metadata ? 'parent_slot' AND metadata ? 'shard'
       ORDER BY started_at DESC LIMIT 1) AS prior
    FROM public.scheduler_runs WHERE job_name='refresh-steam-reviews'
    AND started_at>now()-interval '24 hours' AND metadata ? 'review_reserved'`;
  if(!Number.isSafeInteger(row?.charged)||row.charged<0||row.charged+reserve>daily)return null;
  const priorShard=row.prior??null;
  if(priorShard!==null && (!Number.isInteger(priorShard)||priorShard<0||priorShard>=127))return null;
  return {priorShard,reserve};
}

export async function fits(sql,now=Date.now()) {
  return (await reviewReservation(sql,now))!==null;
}
