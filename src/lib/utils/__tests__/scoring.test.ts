import { describe, expect, it } from "vitest";
import { computeConfidence, computeProviderVerdict, effectiveEvidenceReviewCount, getVerdictLabel, resolveCommunityEvidenceSource } from "../scoring";

describe("scoring evidence trust", () => {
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
