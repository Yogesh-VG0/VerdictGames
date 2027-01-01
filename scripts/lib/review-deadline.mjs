// One durable receipt per health run, shared by the standalone and companion jobs.
// Re-running the same workflow cannot turn one timeout into three.
export async function recordReviewDeadline(sql, timedOut, run) {
  if (!/^[1-9]\d{0,19}$/.test(run??'')) {
    if (process.env.GITHUB_ACTIONS==='true') throw Error('Missing review health run ID');
    return timedOut ? 1 : 0;
  }
  return sql.begin(async tx=>{
    await tx.unsafe("SET LOCAL lock_timeout='250ms'; SET LOCAL statement_timeout='1200ms'; SET LOCAL transaction_timeout='4500ms'").simple();
    await tx`SELECT pg_advisory_xact_lock(1464297291,41778)`;
    const rows=await tx`SELECT metadata->>'github_run_id' AS run,metadata->>'timeouts' AS streak FROM public.scheduler_runs
      WHERE job_name='review-coverage-check' ORDER BY started_at DESC LIMIT 1`;
    const latest=rows[0];
    const next=deadlineStreak(latest,timedOut,run);
    if(latest?.run!==run) await tx`INSERT INTO public.scheduler_runs(job_name,status,finished_at,metadata)
      VALUES('review-coverage-check',${next>=3?'error':next?'deferred':'success'},now(),${tx.json({github_run_id:run,timeouts:next})})`;
    return next;
  });
}
export function deadlineStreak(previous, expired, run) {
  const n=Number(previous?.streak??0);
  if(!Number.isSafeInteger(n)||n<0) throw Error('Invalid health history');
  if(previous?.run===run)return n;
  return expired?n+1:0;
}
