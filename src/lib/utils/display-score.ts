import { hasUnreleasedStatus } from "./release-status";
type ScoredCard = {releaseStatus?:string|null;releaseDate?:string|null;score: number; verdictLabel: string; isProvisional?: boolean; isPreview?: boolean};

export function hasRealScore(game: ScoredCard): boolean {
  return !hasUnreleasedStatus({release_status:game.releaseStatus}) && !(game.releaseDate && Date.parse(game.releaseDate)>Date.now()) && !game.isPreview && !game.isProvisional && Number.isFinite(game.score) && game.score > 0 &&
    !['CANCELLED', 'NOT YET RATED', 'JUST RELEASED', 'COMING SOON'].includes(game.verdictLabel);
}

export function studioAverage(games: readonly ScoredCard[]) {
  const rated = games.filter(hasRealScore);
  return rated.length ? Math.round(rated.reduce((sum, game) => sum + game.score, 0) / rated.length) : null;
}
