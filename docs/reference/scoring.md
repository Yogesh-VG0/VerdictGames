# Verdict scoring

[Technical reference](../../DOCUMENTATION.md) · [Scoring engine](../../src/lib/utils/scoring.ts) · [Model mapper](../../src/lib/db/mappers.ts) · [Tests](../../src/lib/utils/__tests__/scoring.test.ts)

Verdict Games keeps the synthesized Verdict score, provider scores, confidence, display label and discovery rank as separate values. The rules below describe the engine and the public mapper at the production code baseline.

## Community evidence

The Next.js ingester, hosted ingestion script and legacy admin backfill share one scoring engine. It accepts Steam evidence only when integer counts satisfy `0 ≤ positive ≤ total` and `total > 0`. With a positive RAWG rating and a reported rating count, it can estimate community counts. For rating `r` and count `n`, the estimated positive count is `round(n × clamp((r − 1) / 4, 0, 1))`. A RAWG 4.2/5 therefore maps to 80% before the confidence interval. This is a model input derived from the average rating. RAWG does not supply a count of positive reviews for this calculation.

For `n > 0`, set `p = positive / n` and `z = 1.96`. The community score is the lower endpoint of the Wilson 95% interval, scaled and rounded.

```text
Wilson = max(0, (p + z²/(2n) − z × √((p(1−p) + z²/(4n))/n)) / (1 + z²/n))
community = round(100 × Wilson)
```

Both Wilson and the community score return zero for a zero sample. A positive ratio of 90% with 9/10 reviews yields a community score of 60. At 900/1,000 it yields 88. A source with no usable ratings normally leaves the stored community value null. Community reviews written on Verdict Games have their own rating data. The current ingest formula draws its community count from Steam or the RAWG approximation.

## Critic evidence

The engine takes the rounded mean of available positive IGDB critic aggregate and Metacritic scores on a 0–100 scale. A single qualifying source supplies the entire critic score and a source count of one. Zero qualifying sources return null and a source count of zero. Ingestion uses the RAWG Metacritic field and keeps each provider value and the critic source count available for attribution.

## Confidence

Evidence source is determined independently of the number displayed on the card.

| Community source | Selection | Effective review count `e` | Review cap `k` | Source bonus |
| --- | --- | ---: | ---: | ---: |
| Steam | Valid positive/total Steam sample | Actual Steam review count | 0.65 | 0.15 |
| RAWG fallback | Positive RAWG rating and positive review count | `min(300, round(count × 0.12))` | 0.28 | 0.05 |
| None | Neither qualification applies | 0 | 0 | 0 |

`reviewComponent = min(k, log10(e) / log10(10000) × k)` for positive `e` and `k`. It is zero otherwise. Add the community bonus, 0.12 for the first critic source and 0.08 for the second. Clamp the sum at 1. The actual confidence is a heuristic evidence score. The Wilson interval is the statistical calculation.

For example, 1,000 Steam reviews and two critic sources give `0.65 × 3/4 + 0.15 + 0.12 + 0.08 = 0.8375`. The same RAWG count gives an effective count of 120 and a confidence of approximately 0.396 with the same two critic sources. The Wilson RAWG approximation still uses the original estimated counts. The effective count is for confidence and qualifying discovery evidence.

## Blend and labels

An observed zero-positive community sample contributes a score of zero to the blend. A missing sample contributes no weight. Ignore out-of-range evidence. Round the verdict to an integer from 1 to 100 when evidence exists. Zero is reserved for an absent verdict.

| Evidence available | Verdict calculation |
| --- | --- |
| Community and critic | `w = 0.55 + 0.10 × confidence`, then `community × w + critic × (1 − w)` |
| Community only | `d = 0.80 + 0.20 × confidence`, then `community × d + 70 × (1 − d)` |
| Critic only | `critic × 0.95 + 70 × 0.05` |
| Neither | 0 |

Continuing the Steam example, 900 positive reviews out of 1,000 produce 88. Critic scores 92 and 96 produce 94. The community weight is 0.63375, yielding 90. With this confidence, the label is **MUST PLAY**. Critic-only 92 produces 91, but one critic source alone gives confidence 0.12 and caps the label at **WORTH IT**.

| Confidence | MUST PLAY | WORTH IT | MIXED | SKIP |
| --- | ---: | ---: | ---: | ---: |
| Below 0.30 | — | ≥75 | ≥50 | <50 |
| 0.30 to below 0.50 | ≥90 | ≥72 | ≥50 | <50 |
| At least 0.50 | ≥88 | ≥72 | ≥50 | <50 |

The engine first honors explicit upcoming or just-released inputs and returns `NOT YET RATED` for a missing score. Public lifecycle logic in the mapper determines the final label.

## Public score and release states

The row mapper evaluates one observation clock. It normalizes stored release status spelling and applies these cases in order.

1. Explicit cancellation produces `CANCELLED` and zero visible score. Future or explicitly unreleased games produce `COMING SOON`. A stored provisional flag or legacy upcoming label also qualifies unless verified full release or the recent-window rule supersedes it. Early Access can be playable while its full release is pending.
2. A known date within 0–14 UTC days and fewer than 20 reviews produces `JUST RELEASED`.
3. Fewer than 20 reviews with neither qualifying critic nor Steam evidence produces `NOT YET RATED`. The same label applies when no positive finite Verdict exists and the legacy score is nonpositive, invalid or unsupported by reviews.
4. A positive finite v2 score is rounded and labeled using the confidence thresholds above. Cards can show “Limited rating evidence” when displaying a real score with confidence below 0.30.
5. A remaining legacy score passes through unchanged at 50 reviews or more. Below 50, the mapper uses `round((score × reviews + 75 × 50) / (reviews + 50))`. The same confidence thresholds apply to the legacy display fallback. This display fallback is separate from the legacy ranking prior.

The generic rank helper uses `verdict × (0.5 + 0.5 × confidence) + 70 × (0.5 − 0.5 × confidence)` for a positive v2 value. Its legacy prior is `(score × reviews + 75 × 200) / (reviews + 200)`. Surface eligibility, current activity, release window and canonical deduplication still shape ranks. The label, shown score and rank can therefore differ in purpose. [Quality and eligibility](../../src/lib/utils/quality.ts) · [Release status](../../src/lib/utils/release-status.ts) · [Discovery ranking](../../src/lib/services/catalogue-discovery-ranking.ts)

## Summaries and historical behavior

The original provider waterfall favored Steam, then IGDB, Metacritic and RAWG. Current ingestion preserves the legacy score column for compatibility and writes the computed Verdict to it. It stores zero when no evidence qualifies. Fixed 50/30/20 descriptions in earlier documentation are superseded. March introduced the multi-signal engine and the November corrections distinguished fallback evidence, launch windows and persistent unrated states.

Ingestion and mapping regenerate score summaries from available evidence. Cancellation, provisional and recent launches use lifecycle-specific text. The mapper filters only known legacy tag-generated claims, preserves authored prose, and describes ratings without inferring narrative, gameplay or technical quality. [Ingest](../../src/lib/services/ingest.ts) · [Backfill](../../src/app/api/admin/backfill-scores/route.ts) · [Scoring history](../architecture/history.md)

## December 7, 2026 scoring review

The review traced provider evidence through ingestion, the admin backfill, score labels, display projection, discovery ranking, prepared Compare and signed game documents. It checked a saved eligible projection of 8,344 unique UUIDs, with no out-of-range stored score or confidence values. Eight rows had a Steam listing and RAWG evidence but no observed Steam reviews or legacy Steam attribution. Listing membership no longer upgrades the evidence tier. Four rows had a legacy user score without a Steam identity. The public mapper no longer exposes those values as Steam ratings. The public snapshot omitted raw positive Steam counts, so this review cannot independently recompute every stored score.

The scorer no longer treats zero positive Steam reviews as missing when a valid sample exists. Ingestion no longer invents a rating from an empty response, and the legacy backfill leaves historically ambiguous Steam data for a fresh sample. Compare and game detail use the same qualified Steam aggregate as the provider score chip. The community and critic bars use the stored model components. A newly published provider aggregate can be fresher than the evidence used in an earlier Verdict calculation. The current aggregate and stored Verdict remain individually attributed.

Rockstar confirmed the November 19, 2026 console release. The current GTA VI catalogue inputs observed during this review were RAWG 3.86 from 104 ratings, community model score 62, IGDB critic aggregate 98 and confidence 0.2455. They reproduce **77 / WORTH IT** with limited evidence. The previous signed document contained **55 / MIXED**. Signed rendering now copies current authoritative scoring and release evidence for eligible exact identities, including non-Steam games. Newly rendered game documents revalidate against the existing identity- and visibility-checked detail API after hydration. Older immutable documents acquire the new runtime through signed publication. [Rockstar release announcement](https://www.rockstargames.com/newswire/article/39akk424a9oo53/grand-theft-auto-vi-now-available)
