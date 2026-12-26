import { describe, expect, it } from "vitest";
import { computeConfidence, computeProviderVerdict, displaySteamReviewEvidence, effectiveEvidenceReviewCount, getVerdictLabel, ingestionVerdict, resolveCommunityEvidenceSource, verdictConfidencePercent } from "../scoring";

describe("measured provider writes", () => {
  const empty = { rawgRating: null, rawgCount: null, igdbRating: null, metacritic: null };
  const rawg = { ...empty, rawgRating: 4, rawgCount: 60 };
  const zero = { total_positive: 0, total_negative: 0, total_reviews: 0 };
  it("defers missing evidence on insert and never replaces a prior Steam pool with a fallback", () => {
    expect(ingestionVerdict(null, undefined, empty)).toBeNull();
    expect(ingestionVerdict(zero, null, empty)).toBeNull();
    expect(ingestionVerdict(null, 35, rawg)).toBeNull();
    expect(ingestionVerdict(zero, 35, rawg)).toBeNull();
    expect(ingestionVerdict(zero, null, { ...rawg, igdbRating: 110, metacritic: -1 }))
      .toMatchObject({ scoreSource: "rawg", reviewCount: 60, steamTotalCount: null });
  });
  it("requires all Steam counters from the same complete sample, including real zero positives", () => {
    const summary = { total_positive: 0, total_negative: 8, total_reviews: 8 };
    expect(ingestionVerdict(summary, 7, rawg))
      .toMatchObject({ scoreSource: "steam", communityScore: 0, reviewCount: 8 });
    for (const total_negative of [7, -1, 8.1, NaN, 2147483648]) {
      expect(ingestionVerdict({ ...summary, total_negative }, undefined, rawg)).toBeNull();
    }
  });
});

describe("scoring evidence trust", () => {
  it("distinguishes low, missing and provisional confidence", () => {
    expect(verdictConfidencePercent({ score: 74, confidence: 0 })).toBe(0);
    expect(verdictConfidencePercent({ score: 74, confidence: 0.617 })).toBe(62);
    expect(verdictConfidencePercent({ score: 74 })).toBeUndefined();
    expect(verdictConfidencePercent({ score: 74, confidence: Infinity })).toBeUndefined();
    expect(verdictConfidencePercent({ score: 74, confidence: 0.8, isProvisional: true })).toBeUndefined();
  });
  it("prefers direct Steam evidence over fallback counts", () => {
    const steamConfidence = computeConfidence(4000, 0, "steam");
    const fallbackConfidence = computeConfidence(4000, 0, "fallback");

    expect(steamConfidence).toBeGreaterThan(fallbackConfidence);
    expect(steamConfidence - fallbackConfidence).toBeGreaterThan(0.25);
  });

  it("heavily discounts fallback review volume", () => {
    expect(effectiveEvidenceReviewCount(4000, "steam")).toBe(4000);
    expect(effectiveEvidenceReviewCount(4000, "fallback")).toBe(300);
    expect(effectiveEvidenceReviewCount(0, "fallback")).toBe(0);
  });

  it("resolves community evidence source in the expected priority order", () => {
    expect(resolveCommunityEvidenceSource({
      steamTotalCount: 1200,
      hasSteamData: true,
      rawgRating: 4.7,
      reviewCount: 1200,
    })).toBe("steam");

    expect(resolveCommunityEvidenceSource({
      rawgRating: 4.4,
      reviewCount: 800,
    })).toBe("fallback");

    expect(resolveCommunityEvidenceSource({
      rawgRating: null,
      reviewCount: 0,
    })).toBe("none");
  });

  const sample = { steamPositiveCount: null, steamTotalCount: null, rawgRating: null, rawgCount: null,
    igdbRating: null, metacritic: null };

  it('keeps a valid zero-positive community sample in the critic blend', () => {
    const result = computeProviderVerdict({ ...sample, steamPositiveCount: 0, steamTotalCount: 100, igdbRating: 90 });
    expect(result).toMatchObject({ communityScore: 0, criticScore: 90, reviewCount: 100, verdictScore: 35 });
  });

  it('uses the RAWG sample when the Steam response has impossible counts', () => {
    const input = { ...sample, rawgRating: 3.86, rawgCount: 104, igdbRating: 98 };
    const result = computeProviderVerdict({ ...input, steamPositiveCount: 12, steamTotalCount: 10 });
    expect(result).toEqual(computeProviderVerdict(input));
    expect(result).toMatchObject({ communityScore: 62, criticScore: 98, verdictScore: 77, reviewCount: 104 });
    expect(getVerdictLabel(result.verdictScore, result.confidence, false, false)).toBe('WORTH IT');
  });

  it('does not grade an empty or out-of-range payload or infer a release state from it', () => {
    expect(computeProviderVerdict({ ...sample, igdbRating: 127, metacritic: Infinity, rawgRating: 6, rawgCount: 200 }))
      .toMatchObject({ verdictScore: 0, confidence: 0, reviewCount: 0 });
    expect(getVerdictLabel(0, 0, false, false)).toBe('NOT YET RATED');
    expect(getVerdictLabel(77, 0.24, true, false)).toBe('COMING SOON');
    expect(getVerdictLabel(99, NaN, false, false)).toBe('WORTH IT');
  });
});

describe('displayed Steam review evidence', () => {
  const spaceStation = { steamAppId: 1255460, scoreSource: 'rawg', reviewCount: 9,
    steamRatingLabel: 'No user reviews' };

  it('keeps RAWG votes out of the Steam review count when a legacy Steam label remains', () => {
    expect(displaySteamReviewEvidence(spaceStation)).toBeNull();
  });

  it('shows exact Steam counts independently of provider inputs used by the Verdict', () => {
    const steamReviewSummary = { appId: 1255460, observedAt: 1, scope: 'all-languages', purchase: 'steam',
      total: 40, positive: 0, negative: 40, label: 'Negative' } as const;
    expect(displaySteamReviewEvidence({ ...spaceStation, steamReviewSummary }))
      .toEqual({ label: 'Negative', count: 40, percent: 0 });
  });

  it('requires a Steam count even when the older score source claims Steam', () => {
    expect(displaySteamReviewEvidence({ steamAppId: 1620, scoreSource: 'steam', reviewCount: 100,
      userScore: 0 })).toBeNull();
  });

  it('preserves the percentage and label when the stored counts match', () => {
    expect(displaySteamReviewEvidence({ steamAppId: 1, scoreSource: 'steam', reviewCount: 40, steamReviewCount: 40,
      steamRatingLabel: 'Mixed', userScore: 50 })).toEqual({ label: 'Mixed', count: 40, percent: 50 });
  });

  it('exposes the Steam total without attaching a rating from a different sample', () => {
    expect(displaySteamReviewEvidence({ steamAppId: 1, scoreSource: 'steam', reviewCount: 40, steamReviewCount: 80,
      steamRatingLabel: 'Mixed', userScore: 50 })).toEqual({ label: undefined, count: 80, percent: null });
  });
});
