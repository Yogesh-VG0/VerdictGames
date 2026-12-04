// Steam's all-language review summary is separate from Verdict scoring and
// from the English excerpt cache. Never infer a total from a page of reviews.
export function parseSteamReviewSummary(summary) {
  const { total_reviews: total, total_positive: positive, total_negative: negative, review_score_desc: label } = summary ?? {};
  if (![total, positive, negative].every(value => Number.isSafeInteger(value) && value >= 0) ||
      positive + negative !== total || typeof label !== 'string' ||
      !/^[A-Za-z][A-Za-z -]{0,59}$/.test(label)) return null;
  return { scope: 'all-languages', purchase: 'steam', total, positive, negative, label };
}

export function steamReviewSummaryForApp(value, appId, now = Date.now()) {
  if (!value || !Number.isSafeInteger(appId) || appId < 1 || value.appId !== appId ||
      value.scope !== 'all-languages' || value.purchase !== 'steam' ||
      !Number.isSafeInteger(value.observedAt) || value.observedAt <= 0 || value.observedAt > now) return null;
  const summary = parseSteamReviewSummary({ total_reviews: value.total, total_positive: value.positive,
    total_negative: value.negative, review_score_desc: value.label });
  return summary ? { ...summary, appId, observedAt: value.observedAt } : null;
}
