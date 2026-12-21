import type { HomepageData } from './homepage';

// Throw on regeneration failure so Next retains the last complete render.
// A first build without a usable snapshot must never become promotable.
export function requireCompleteHome(
  result: {data: HomepageData; degraded: boolean},
  anticipated: {data: readonly unknown[]; degraded: boolean},
) {
  const {hero, trending, newReleases, recommendations, topRated} = result.data;
  if (result.degraded || anticipated.degraded || !anticipated.data.length ||
      new Set(hero.map(game => game.id)).size < 13 ||
      [trending, newReleases, recommendations, topRated].some(rail => !rail.length)) {
    throw new Error('Incomplete homepage snapshot');
  }
}
