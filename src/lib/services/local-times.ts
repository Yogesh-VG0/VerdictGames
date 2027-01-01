import raw from './local-times.json';
type Entry = (typeof raw)[keyof typeof raw];
const times: Record<string,Entry> = raw;
type Hours = number | null;
export type ObservedTimes = {source:number;playtime?:{count:number;main:Hours;extra:Hours;complete:Hours}};
export function gameTimes(game: {id:string;slug:string;igdb_id?:number|null}, stored?:ObservedTimes) {
  if (!game.igdb_id) return;
  if (stored?.source === game.igdb_id && stored.playtime) {
    const {count,main,extra,complete} = stored.playtime;
    if (!Number.isSafeInteger(count) || count < 3) return;
    if ([main,extra,complete].some(v=>v!==null && !(Number.isFinite(v) && v>0))) return;
    if (main || extra || complete) return {count,main,extra,complete};
    return;
  }
  const t = times[String(game.igdb_id)];
  if (!t || t.id !== game.id || t.slug !== game.slug || t.submissions < 3) return;
  return { count:t.submissions, main:t.main_hours, extra:t.extras_hours, complete:t.completion_hours };
}
