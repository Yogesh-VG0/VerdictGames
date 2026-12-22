import { unstable_cache } from 'next/cache';
import { getIgdbReleaseDates } from '@/lib/external/igdb';
import { boundedHomepageRead, currentHomepageSignal } from '@/lib/services/homepage-budget';
import { normalizeTitle } from '@/lib/utils/slugify';
import { selectIgdbTiming, type ReleaseTiming } from '@/lib/utils/release-timing';
export { getReviewedReleaseTiming } from '@/lib/utils/reviewed-release-timing';

type Identity = { title: string; igdbId?: number | null };

const readDates = unstable_cache((names: string[], ids: number[]) => getIgdbReleaseDates(names, ids),
  ['igdb-release-precision-v1'], { revalidate: 3600 });

export async function readReleaseTimings(games: Identity[], calendar = false, onIncomplete?: () => void) {
  if (!games.length || !process.env.TWITCH_CLIENT_ID || !process.env.TWITCH_CLIENT_SECRET) return () => undefined;
  const names = [...new Set(games.filter(game => !game.igdbId).map(game => game.title))].sort();
  const ids = [...new Set(games.flatMap(game => game.igdbId ? [game.igdbId] : []))].sort((a, b) => a - b);
  // A single alphabetical prefix loses late-sorting titles in dense months.
  // Keep the existing non-calendar budget and the same overall deadline.
  const records = new Map<number, Awaited<ReturnType<typeof readDates>>[number]>();
  await boundedHomepageRead(1000, async () => {
    const batches = calendar ? Math.ceil(Math.max(names.length, ids.length) / 100) : 1;
    for (let i = 0; i < batches; i++) {
      currentHomepageSignal()?.throwIfAborted();
      const page = await readDates(names.slice(i*100, i*100+100), ids.slice(i*100, i*100+100));
      currentHomepageSignal()?.throwIfAborted();
      if (page.length >= 200) throw new Error('Incomplete IGDB evidence page');
      for (const row of page) records.set(row.id, row);
    }
  }).catch(() => onIncomplete?.());
  const rows = [...records.values()];
  return (game: Identity, date?: string | null): ReleaseTiming | undefined => {
    const matches = rows.filter(row => game.igdbId ? row.id === game.igdbId : normalizeTitle(row.name) === normalizeTitle(game.title));
    if (matches.length !== 1) return undefined;
    return selectIgdbTiming(matches[0].release_dates ?? [], date);
  };
}

export { selectIgdbTiming };
