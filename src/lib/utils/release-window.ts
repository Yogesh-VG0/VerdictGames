import type { CalendarGame, CalendarMonthResponse } from '@/lib/types';

export type ReleaseRange = 'week' | 'last30';
export function releaseRange(value: unknown): ReleaseRange | undefined {
  return value === 'week' || value === 'last30' ? value : undefined;
}

export function releaseWindow(range: ReleaseRange, now: Date) {
  const shift = (days: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()+days)).toISOString().slice(0,10);
  const start = range === 'week' ? -((now.getUTCDay()+6)%7) : -29;
  const first = shift(start);
  const last = shift(range === 'week' ? start+6 : 0);
  const months = [first.slice(0,7)];
  // A 30-day interval can touch January, February and March.
  while (months.at(-1)! < last.slice(0,7)) {
    const cursor = new Date(months.at(-1)+'-01T00:00:00Z');
    cursor.setUTCMonth(cursor.getUTCMonth()+1);
    months.push(cursor.toISOString().slice(0,7));
  }
  return {first,last,months};
}

export function calendarDay(game: Pick<CalendarGame,'releaseTiming'|'releaseDate'>) {
  const timing=game.releaseTiming;
  return timing ? timing.precision === 'day' ? timing.value : '' : game.releaseDate?.slice(0,10) || '';
}

export async function loadReleaseWindow(range: ReleaseRange, now: Date, load: (month:string)=>Promise<CalendarMonthResponse>) {
  const {first,last,months}=releaseWindow(range,now);
  const batches=await Promise.allSettled(months.map(month=>load(month)));
  const data: CalendarMonthResponse={month:now.toISOString().slice(0,7),items:[],gxSource:'empty',gxCount:0,dbCount:0};
  for (const [i,result] of batches.entries()) {
    if (result.status==='rejected' || result.value.month!==months[i]) {
      data.unavailable=true;
      continue;
    }
    const batch=result.value;
    if (batch.unavailable) data.unavailable=true;
    for (const game of batch.items) {
      const day=calendarDay(game);
      if (day.startsWith(batch.month+'-') && day>=first && day<=last) data.items.push(game);
    }
  }
  return data;
}
