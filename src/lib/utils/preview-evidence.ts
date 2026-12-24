// RAWG community and Metacritic observations remain separate provider
// fields. Neither constitutes a calculated catalogue score or verdict.
export function previewVerdict(upcoming: boolean) {
  return {
    score: 0,
    verdictLabel: upcoming ? 'COMING SOON' as const : 'NOT YET RATED' as const,
    isPreview: true,
    previewSource: 'rawg' as const,
    scoreSource: 'rawg' as const,
  };
}

export function rawgRatingEvidence(rating: number | undefined, count: number) {
  if (!rating || !Number.isFinite(rating) || rating <= 0 || rating > 5 ||
      !Number.isSafeInteger(count) || count < 1) return null;
  // Context only. The 100-review Verdict chart floor does not filter RAWG.
  return { rating: rating.toFixed(2), count, limited: count < 100 };
}
