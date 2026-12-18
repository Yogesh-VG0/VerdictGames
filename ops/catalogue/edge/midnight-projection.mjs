import {admittedCatalogue,readLanes,shellWindow,remainingAcceptancePermits} from './read-admission.mjs';
import {visibilityPermitsServing} from '../database/withdrawal-ledger.mjs';

// During the last 120 seconds the existing admission API is closed for
// every lane. Prepay a bounded block from BOTH days before the first
// projection lookup. The normal admission slot already contains tomorrow's
// debit even if the process is evicted or old code is restored.
const day=86400000;
const maxPermits=32,perProbe=8;
const schema='CREATE TABLE IF NOT EXISTS midnight_projection (slot INTEGER PRIMARY KEY CHECK(slot=1), day INTEGER NOT NULL, priorHeld INTEGER NOT NULL, priorPermits INTEGER NOT NULL, blocks INTEGER NOT NULL, spent INTEGER NOT NULL)';
const one=(sql,q,...args)=>sql.exec(q,...args).toArray()[0];
const lane=readLanes.projection;
function open(sql,start) {
  return !!one(sql,"SELECT 1 FROM admission WHERE slot=1 AND lane='projection' AND day=? AND closed=0",start+day);
}
export function closeMidnight(sql,start) {
  // A late overrun from either a closing-day read or a boundary probe
  // freezes the precharged day too. Never issue a replacement block.
  sql.exec("UPDATE admission SET closed=1 WHERE slot=1 AND lane='projection' AND day=?",start+day);
}
function debit(sql,start) {
  const now=shellWindow(Date.now());
  if(!now?.midnight||now.start!==start)return false;
  sql.exec(schema);
  const prior=one(sql,'SELECT * FROM admission WHERE slot=1');
  if(!prior||prior.lane!=='projection'||prior.closed!==0)return false;
  if(prior.day===start) {
    const reserved=remainingAcceptancePermits(sql,start);
    const blocks=Math.min(maxPermits,lane.requests-prior.permits-reserved,
      Math.floor((lane.rows-prior.held)/lane.hold)-reserved);
    if(!Number.isSafeInteger(blocks)||blocks<1||blocks+remainingAcceptancePermits(sql,start+day)>Math.min(lane.requests,Math.floor(lane.rows/lane.hold)))return false;
    const previous=one(sql,'SELECT day FROM midnight_projection WHERE slot=1');
    if(previous&&previous.day>=start)return false;
    sql.exec('INSERT OR REPLACE INTO midnight_projection VALUES(1,?,?,?,?,0)',
      start,prior.held+blocks*lane.hold,prior.permits+blocks,blocks);
    sql.exec("UPDATE admission SET day=?,held=?,permits=? WHERE slot=1",start+day,blocks*lane.hold,blocks);
  }
  if(!open(sql,start))return false;
  return !!one(sql,`UPDATE midnight_projection SET spent=spent+? WHERE slot=1 AND day=?
    AND spent+?<=blocks*? AND EXISTS (SELECT 1 FROM admission WHERE slot=1 AND held>=blocks*? AND permits>=blocks)
    RETURNING spent`,perProbe,start,perProbe,lane.hold,lane.hold);
}
export async function midnightProbe(storage,visibility,generation,start) {
  if(!/^[a-f0-9]{64}$/.test(generation)||!Number.isSafeInteger(start))return false;
  const sql=storage.sql;
  if(!storage.transactionSync(()=>debit(sql,start)))return false;
  // No refunds, no previous-day pool and no reuse of a visibility result.
  const stub={close:()=>closeMidnight(sql,start)};
  const db=admittedCatalogue(visibility,{start,stub,deadline:start+day,hold:perProbe});
  return await visibilityPermitsServing(db,generation,generation) &&
    shellWindow(Date.now())?.start===start&&open(sql,start);
}
