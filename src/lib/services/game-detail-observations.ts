import type { Game } from '@/lib/types';
import { steamReviewSummaryForApp } from '@/lib/external/steam-review-summary.mjs';

export type PlayerObservation = Pick<Game, 'id' | 'slug' | 'steamAppId' | 'currentPlayers' | 'playersUpdatedAt'>;

function playerTime(game: PlayerObservation, now: number) {
  const time = Date.parse(game.playersUpdatedAt ?? '');
  return time > 0 && time <= now && Number.isSafeInteger(game.currentPlayers) &&
    game.currentPlayers! >= 0 && game.currentPlayers! <= 2_147_483_647 ? time : 0;
}

// The public review panel already resolves a game. Reuse its observation
// only for the same listing. Never replace a fresher API observation.
export function detailPlayerObservation(
  game: Game, panel?: PlayerObservation, now = Date.now(),
): PlayerObservation | undefined {
  if (game.isPreview || !game.steamAppId || game.steamAppId < 1) return undefined;
  const current = playerTime(game, now);
  if (panel && panel.id === game.id && panel.slug === game.slug &&
      panel.steamAppId === game.steamAppId && playerTime(panel, now) > current) return panel;
  return current ? game : undefined;
}

// HTML, React Query and the API have independent cache lifetimes. Compare
// provider observation times per field, never response time or count size.
export function reconcileDetailObservations(
  previous: Game | null | undefined, incoming: Game | null, now = Date.now(),
): Game | null {
  if (!incoming || !previous || incoming === previous || previous.isPreview || incoming.isPreview ||
      incoming.id !== previous.id || incoming.slug !== previous.slug ||
      !incoming.steamAppId || incoming.steamAppId !== previous.steamAppId) return incoming;

  const app = incoming.steamAppId;
  const prior = steamReviewSummaryForApp(previous.steamReviewSummary, app, now);
  const next = steamReviewSummaryForApp(incoming.steamReviewSummary, app, now);
  let game = incoming;
  // Preserve the provider's one-day purchaser-summary retention limit. The
  // scoring cohort (reviewCount, userScore and Verdict) stays with its row.
  if (prior && now - prior.observedAt <= 86_400_000 && prior.observedAt > (next?.observedAt ?? 0)) {
    game = { ...game, steamReviewSummary: prior, steamReviewCount: prior.total, steamRatingLabel: prior.label };
  }
  if (playerTime(previous, now) > playerTime(incoming, now)) {
    game = { ...game, currentPlayers: previous.currentPlayers, playersUpdatedAt: previous.playersUpdatedAt };
  }
  return game;
}
