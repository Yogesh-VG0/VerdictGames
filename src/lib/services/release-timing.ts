import { unstable_cache } from 'next/cache';
import { getIgdbReleaseDates } from '@/lib/external/igdb';
import { boundedHomepageRead, currentHomepageSignal } from '@/lib/services/homepage-budget';
import { normalizeTitle } from '@/lib/utils/slugify';
import { selectIgdbTiming, type ReleaseTiming } from '@/lib/utils/release-timing';
export { getReviewedReleaseTiming } from '@/lib/utils/reviewed-release-timing';

type Identity = { id?:string; title: string; igdbId?: number | null };

const readDates = unstable_cache((names: string[], ids: number[]) => getIgdbReleaseDates(names, ids),
  ['igdb-release-precision-v1'], { revalidate: 3600 });

export async function readReleaseTimings(games: Identity[], calendar = false, onIncomplete?: () => void) {
  if (process.env.NODE_ENV === 'production') {
    const {storedReleaseEvidence} = await import('./stored-release-evidence');
    return storedReleaseEvidence(games,onIncomplete);
  }
  if (!games.length || !process.env.TWITCH_CLIENT_ID || !process.env.TWITCH_CLIENT_SECRET) return () => undefined;
  const names = [...new Set(games.filter(game => !game.igdbId).map(game => game.title))].sort();
  const ids = [...new Set(games.flatMap(game => game.igdbId ? [game.igdbId] : []))].sort((a, b) => a - b);
  // A single alphabetical prefix loses late-sorting titles in dense months.
  // Keep the existing non-calendar budget and the same overall deadline.
  type ReleaseRow = Awaited<ReturnType<typeof readDates>>[number];
  const records = new Map<number, ReleaseRow>();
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
  // Build the title index once per response. Keep ambiguous names unresolved
  // even when one of the matching editions has no release evidence.
  const titles = new Map<string, ReleaseRow | null>();
  for (const row of records.values()) {
    const key = normalizeTitle(row.name);
    if (key) titles.set(key, titles.has(key) ? null : row);
  }
  return (game: Identity, date?: string | null): ReleaseTiming | undefined => {
    const row = game.igdbId ? records.get(game.igdbId) : titles.get(normalizeTitle(game.title));
    return row ? selectIgdbTiming(row.release_dates ?? [], date) : undefined;
  };
}

export { selectIgdbTiming };
