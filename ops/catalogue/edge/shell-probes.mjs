import { admittedCatalogue, readLanes, readWindow } from './read-admission.mjs';
import { visibilityPermitsServing } from '../database/withdrawal-ledger.mjs';

// One instance per projection object. Keep only unused budget in memory.
// Eviction, ambiguity or concurrent completion can waste capacity, never
// recreate it. No decision or pending D1 response is shared with later probes.
export function shellProbes(authority, sql, visibility) {
  let spare;
  const open = start => readWindow(Date.now())?.start === start &&
    sql.exec("SELECT 1 FROM admission WHERE slot=1 AND lane='projection' AND day=? AND closed=0", start)
      .toArray().length === 1;
  return async (generation,start) => {
    const window = readWindow(Date.now());
    if (window?.start !== start || !/^[a-f0-9]{64}$/.test(generation)) return false;
    const grant = spare?.generation === generation && spare.start === start && open(start)
      ? spare : authority.reserve('projection',start);
    spare = undefined; // remove before any await, even if the request later fails
    if (!grant?.ok || grant.start !== start || !Number.isSafeInteger(grant.hold) ||
        grant.hold < 8 || grant.hold > readLanes.projection.hold) return false;

    const meter = {rows:0};
    const db = admittedCatalogue(visibility,{...grant,stub:authority,deadline:window.deadline},meter);
    if (!await visibilityPermitsServing(db,generation,generation) || !open(start)) return false;
    // Charge at least eight rows even for a two-row indexed check. Cap each
    // reservation at four probes and burn all remaining rows on any failure.
    const hold = grant.hold - Math.max(8,meter.rows);
    if (hold >= 8 && (!spare || spare.hold < hold)) spare = {ok:true,start,generation,hold};
    return true;
  };
}
