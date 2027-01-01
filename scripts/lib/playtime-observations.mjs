import {hasOptionalMaintenanceFetchCapacity as room} from './maintenance-provider-budget.mjs';

// One optional batch. Reserve a second attempt for token renewal. No retries.
// A reported small sample suppresses an older estimate. Missing data does not.
export async function playtimeBatch(ids, query, capacity = room) {
  const keys = new Set(ids.filter(id=>Number.isSafeInteger(id)&&id>0));
  if (!keys.size || keys.size>500 || !capacity('https://api.igdb.com',2)) return new Map();
  try {
    await new Promise(resolve=>setTimeout(resolve,275));
    if (!capacity('https://api.igdb.com',2)) return new Map();
    const rows=await query('game_time_to_beats',
      `fields game_id,count,hastily,normally,completely; where game_id = (${[...keys].join(',')}); limit ${keys.size};`);
    const result=new Map();
    if (!Array.isArray(rows)) return result;
    for (const row of rows) {
      if (!keys.has(row.game_id) || result.has(row.game_id) || !Number.isSafeInteger(row.count) || row.count<0) return new Map();
      const hours = s=>Number.isSafeInteger(s)&&s>0 ? s/3600 : null;
      const times={count:row.count,main:hours(row.hastily),extra:hours(row.normally),complete:hours(row.completely)};
      if (times.count<3 || times.main || times.extra || times.complete) result.set(row.game_id,times);
    }
    return result;
  } catch { return new Map(); }
}
