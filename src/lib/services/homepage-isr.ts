import type { HomepageData } from './homepage';

// Player observations normally arrive hourly. Keep the HTML interval below
// the one-hour delivery health threshold. API freshness is independent.
export const HOME_DOCUMENT_SECONDS = 40 * 60;

export function verifiedVercelHome(env = process.env) {
  return (env.VERCEL_ENV === 'preview' || env.VERCEL_ENV === 'production') &&
    env.VERDICT_VERIFIED_HOME === '1';
}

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
    throw new Error('Incomplete homepage snapshot ' + JSON.stringify({
      degraded:result.degraded, hero:hero.length, trending:trending.length,
      latest:newReleases.length, picks:recommendations.length, top:topRated.length,
      anticipated:anticipated.data.length, feedDegraded:anticipated.degraded,
    }));
  }
}
