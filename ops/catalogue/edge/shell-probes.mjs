import { admittedCatalogue, readLanes, readWindow } from './read-admission.mjs';
import { visibilityPermitsServing } from '../database/withdrawal-ledger.mjs';

// All release lanes use one durable quota. A pin only lets us ask D1.
// The active certificate must still authorize that exact generation.
export function admissionGeneration(env,generation,now=Date.now()) {
  const primary=env.READ_ADMISSION_GENERATION;
  if(typeof primary!=='string'||!/^[a-f0-9]{64}$/.test(primary)||
      primary!==env.PUBLIC_CATALOGUE_GENERATION)return false;
  const recovery=env.ADMISSION_RECOVERY_GENERATION;
  const previous=env.ADMISSION_PREVIOUS_GENERATION;
  const until=env.ADMISSION_PREVIOUS_EXPIRES;
  const overlap=previous!==undefined||until!==undefined;
  if(recovery===undefined&&env.ADMISSION_PAIR_EXPIRES===undefined)
    return !overlap&&generation===primary;
  if(typeof recovery!=='string'||!/^[a-f0-9]{64}$/.test(recovery)||recovery===primary||
    typeof env.ADMISSION_PAIR_EXPIRES!=='string'||!/^\d{13}$/.test(env.ADMISSION_PAIR_EXPIRES)||
    !Number.isSafeInteger(now)||now<0||now>=Number(env.ADMISSION_PAIR_EXPIRES))return false;
  if(overlap&&(typeof previous!=='string'||!/^[a-f0-9]{64}$/.test(previous)||
    previous===primary||previous===recovery||typeof until!=='string'||!/^\d{13}$/.test(until)||
    Number(until)>=Number(env.ADMISSION_PAIR_EXPIRES)))return false;
  return generation===primary||generation===recovery||(overlap&&generation===previous&&now<Number(until));
}

// One instance per projection object. Keep only unused budget in memory.
// Eviction, ambiguity or concurrent completion can waste capacity, never
// recreate it. No decision or pending D1 response is shared with later probes.
export function shellProbes(authority, sql, visibility, exactReads = false) {
  // Concurrent D1 completions can each leave a different durable hold.
  // Keep them separate, bounded and scoped to one day and generation.
  let pool;
  const open = start => readWindow(Date.now())?.start === start &&
    sql.exec("SELECT 1 FROM admission WHERE slot=1 AND lane='projection' AND day=? AND closed=0", start)
      .toArray().length === 1;
  return async (generation,start) => {
    const window = readWindow(Date.now());
    if (window?.start !== start || !/^[a-f0-9]{64}$/.test(generation)) return false;
    if (pool?.generation !== generation || pool.start !== start)
      pool = {generation,start,holds:[]};
    const current = pool;
    if (current.holds.length && !open(start)) {
      current.holds.length = 0;
      return false;
    }
    // Remove one whole reservation before yielding. Never refund, join or
    // share partially spent holds, including on an ambiguous read.
    const grant = current.holds.pop() ?? authority.reserve('projection',start);
    if (!grant?.ok || grant.start !== start || !Number.isSafeInteger(grant.hold) ||
        grant.hold < 8 || grant.hold > readLanes.projection.hold) return false;

    const meter = {rows:0};
    const db = admittedCatalogue(visibility,{...grant,stub:authority,deadline:window.deadline},meter);
    if (!await visibilityPermitsServing(db,generation,generation) || current !== pool || !open(start)) {
      current.holds.length = 0;
      return false;
    }
    // The durable reservation is never refunded. Only reuse the remainder
    // of a confirmed two-row primary lookup. Still require eight available
    // before every read. Unexpected query plans retain the conservative charge.
    const charge = exactReads === true && meter.rows === 2 ? 2 : Math.max(8,meter.rows);
    const hold = grant.hold - charge;
    if (hold >= 8 && current.holds.length < 16) current.holds.push({ok:true,start,hold});
    return true;
  };
}
