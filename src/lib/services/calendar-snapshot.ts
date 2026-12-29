import { currentHomepageSignal } from './homepage-budget';
import { sharePending } from './saved-snapshot';
import { getServerSupabase } from '@/lib/supabase/server';
import { activeCalendarRows, calendarFeedKey } from '@/lib/external/calendar-snapshot.mjs';
import { normalizeTitle } from '@/lib/utils/slugify';
import { gxCalendarToGame } from '@/lib/utils/gx-calendar';
import type { CalendarGame } from '@/lib/types';

type CalendarObservation = {
  igdb: number; steam: number | null; slug: string; title: string; platforms: string[];
  date: string; kind: 'early' | 'full'; shot: string | null; cover: string; seen: number;
};

// A week or 30-day window can span multiple months. The public event
// feed is identical across months. Only share the in-flight transport,
// never caller deadlines, freshness checks or month-specific results.
async function fetchCalendarFeed() {
  return getServerSupabase().from('gx_cache').select('payload,fetched_at')
    .eq('feed_key', calendarFeedKey).abortSignal(AbortSignal.timeout(1000)).maybeSingle();
}
const pendingFeed = sharePending<Awaited<ReturnType<typeof fetchCalendarFeed>>>(1);

export async function readCalendarSnapshot(month: string, now = Date.now()) {
  if (process.env.VERDICT_CALENDAR_EVENTS !== 'igdb-v1' ||
      month < new Date(now - 31 * 86400000).toISOString().slice(0,7) ||
      month > new Date(now + 90 * 86400000).toISOString().slice(0,7)) return;
  const {data, error} = await (currentHomepageSignal()
    ? fetchCalendarFeed() : pendingFeed(calendarFeedKey, fetchCalendarFeed));
  const fetched = Date.parse(data?.fetched_at ?? '');
  if (error || !(fetched <= now && now - fetched <= 36 * 3600000)) throw Error('IGDB calendar expired');
  const payload = data?.payload as {capped: boolean};
  const rows: CalendarObservation[] = activeCalendarRows(payload, now);
  return { rows: rows.filter(row => row.date.startsWith(month + '-') && row.seen <= fetched),
    capped: payload.capped === true };
}

// The feed proves a provider date. Only independent evidence may change the
// state to released. Rebuild URLs from validated IDs and never copy scores.
export function appendCalendarObservations(games: CalendarGame[], rows: CalendarObservation[]) {
  const existing = [...games];
  const seen = new Set<string>();
  for (const row of rows) {
    const key = [row.igdb, row.kind, row.date].join(':');
    if (seen.has(key)) continue;
    seen.add(key);
    const titleKey = normalizeTitle(row.title);
    if (existing.some(game => row.slug === game.slug || (row.steam !== null && row.steam === game.steamAppId) ||
        titleKey && titleKey === normalizeTitle(game.title) ||
        row.steam && game.calendarUrl?.startsWith('https://store.steampowered.com/app/' + row.steam + '/'))) continue;
    const game = gxCalendarToGame({ title: row.title, slug: row.slug,
      cover: 'https://images.igdb.com/igdb/image/upload/t_cover_big/' + row.cover + '.jpg',
      url: 'https://www.igdb.com/games/' + row.slug, ctaLabel: 'IGDB', releaseDate: row.date,
      originalReleaseDate: null, hotGame: false, genres: [], platforms: row.platforms,
      tagLabel: row.kind === 'early' ? 'Early Access launch' : 'Full release', tagColor: null });
    games.push({ ...game, id: 'calendar-igdb:' + row.igdb + ':' + row.kind + ':' + row.date,
      releaseTiming: {precision: 'day', value: row.date}, scoreSource: undefined,
      ...(row.shot && { headerImage: 'https://images.igdb.com/igdb/image/upload/t_screenshot_med/' + row.shot + '.jpg' }) });
  }
}
