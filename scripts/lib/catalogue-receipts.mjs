import {createHash} from 'node:crypto';
import {matchesSlot, parseUtcMinute, slots} from '../../ops/maintenance-cron/slots.mjs';

export function maintenanceSource(env, job) {
  const {AUTOMATIC_SLOT:slot,GITHUB_RUN_ID:run}=env;
  if (!slot) return {github_run_id:run||null};
  const at=parseUtcMinute(slot);
  if (!Number.isSafeInteger(at) || !/^[1-9]\d{0,19}$/.test(run??'') || env.CATALOGUE_BUDGET_JOB!==job ||
      env.CATALOGUE_ROTATION_CLAIMED!=='true' ||
      !Object.entries(slots).some(([cron,[name]])=>name===job && matchesSlot(cron,at)))
    throw Error('Invalid maintenance receipt slot');
  return {github_run_id:run,nominal_slot:slot};
}

// One bounded primary-key read AFTER the individual guarded commits. A count
// alone cannot distinguish an old observation from this run's full writes.
export async function verifyFullWrites(sql, rows, coverage) {
  const ids=new Set(rows.map(r=>r.id));
  if (rows.length>124 || ids.size!==rows.length || rows.length!==coverage.fullSuccess ||
      rows.filter(r=>r.rotation).length!==coverage.fullRotationSuccess || coverage.compactSuccess!==0 ||
      rows.some(r=>!r.id || typeof r.rotation!=='boolean' || !Number.isSafeInteger(Date.parse(r.at))))
    throw Error('Invalid complete enrichment cohort');
  const saved=rows.length ? await sql.begin('read only',async tx=>{
    await tx`SET LOCAL lock_timeout='250ms'`;
    await tx`SET LOCAL statement_timeout='1200ms'`;
    return tx`SELECT id, last_enriched_at FROM public.games WHERE id=ANY(${[...ids]}::uuid[]) AND last_enriched_at<=now() LIMIT 125`;
  }) : [];
  const byId=new Map(saved.map(r=>[r.id,r.last_enriched_at]));
  if (saved.length!==rows.length || rows.some(r=>!byId.get(r.id) || new Date(byId.get(r.id)).getTime()!==Date.parse(r.at)))
    throw Error('Full enrichment readback did not match committed games');
  const proof=rows.map(r=>[r.id,r.at,r.rotation]).sort(([a],[b])=>a.localeCompare(b));
  return {verified:rows.length,rotating:coverage.fullRotationSuccess,
    digest:createHash('sha256').update(JSON.stringify(proof)).digest('hex')};
}

export function discoveryOutcome(selected,created,existing,failed,failedLists) {
  if (![selected,created,existing,failed,failedLists].every(n=>Number.isSafeInteger(n)&&n>=0) ||
      selected!==created+existing+failed) throw Error('Invalid discovery counters');
  if (failed && failed===selected) return 'error';
  if (failed || failedLists) return 'deferred';
  return 'success';
}
