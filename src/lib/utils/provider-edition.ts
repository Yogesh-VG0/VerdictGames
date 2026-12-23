// An admin refresh updates one existing identity. New store associations
// and corrected release histories require their separate reviewed pipeline.
type Existing = {title:string; release_date:string|null; rawg_id:number|null; igdb_id:number|null};
type Edition = {id:number;name:string;released?:string|null;first_release_date?:number};
const titleKey = (name:string) => name.normalize('NFKC').trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function existingEdition(row: Existing, provider:'rawg'|'igdb', observed: Edition) {
  const expected = provider === 'rawg' ? row.rawg_id : row.igdb_id;
  if (!expected || !Number.isSafeInteger(expected) || expected <= 0 || observed.id !== expected ||
      !observed.name || !titleKey(row.title) || titleKey(row.title) !== titleKey(observed.name)) return false;
  const date = provider === 'rawg' ? Date.parse(observed.released ?? '') :
    (observed.first_release_date ?? NaN) * 1000;
  return !!row.release_date && Number.isFinite(date) &&
    new Date(date).getUTCFullYear() === Number(row.release_date.slice(0,4));
}
