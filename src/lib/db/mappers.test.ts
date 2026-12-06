/**
 * Regression tests for mapGameRow and related scoring/formatting logic.
 * Covers the exact failure modes found during the March 2026 audit.
 */

import { describe, it, expect } from "vitest";
import { mapGameRow } from "./mappers";
import type { GameRow } from "../supabase/types";
import { hasConflictingIgdbIdentity } from '../utils/reviewed-game-metadata.mjs';
import { isLegacySharedSteamListing } from '../utils/steam-identity.mjs';

it('does not show Judgment Steam ratings for a Lost Judgment catalogue record', () => {
  const row = makeGameRow({ slug: 'lost-judgment', steam_app_id: 2058180, steam_url: 'https://store.steampowered.com/app/2058180/',
    user_score: 94, steam_rating_label: 'Very Positive', current_players: 800, score: 89 });
  const game = mapGameRow(row);
  expect(game.steamAppId).toBeUndefined();
  expect(game.steamRatingLabel).toBeUndefined();
  expect(game.userScore).toBeUndefined();
  expect(game.currentPlayers).toBeUndefined();
  expect(row.user_score).toBe(94);
  expect(isLegacySharedSteamListing('lost-judgment', 2058190)).toBe(false);
});

it('shares the exact reviewed paid classification with compact Search cards', () => {
  const row = makeGameRow({ id: '6b6dba9a-5837-4d3f-befa-16863c9596e7', slug: 'poly-bridge',
    steam_app_id: 367450, rawg_id: undefined, is_free: false, monetization: 'Free' });
  expect(mapGameRow(row).monetization).toBe('Paid');
  expect(mapGameRow({ ...row, steam_app_id: 812260 }).monetization).toBe('Free');
});

it('preserves verified platform corrections when normalizing compact and detail records', () => {
  const row = makeGameRow({ id: 'f0ae279f-169c-4672-bed0-46f9ed222d88', slug: 'apex-legends',
    steam_app_id: 1172470, platforms: ['PC', 'macOS', 'Nintendo Switch'] });
  expect(mapGameRow(row).platforms).toEqual(['PC', 'PlayStation 4', 'PlayStation 5', 'Xbox One', 'Xbox Series X|S', 'Nintendo Switch 2']);
  expect(mapGameRow({ ...row, steam_app_id: 812260 }).platforms).toEqual(row.platforms);
});

/** Minimal valid GameRow factory for testing */
function makeGameRow(overrides: Partial<GameRow> = {}): GameRow {
  return {
    id: "test-id",
    slug: "test-game",
    title: "Test Game",
    subtitle: null,
    cover_image: "https://example.com/cover.jpg",
    header_image: "https://example.com/header.jpg",
    screenshots: [],
    platforms: ["PC"],
    genres: ["Action"],
    tags: [],
    developer: "Test Dev",
    publisher: "Test Pub",
    release_date: "2025-01-01",
    description: "A test game.",
    score: 85,
    verdict_label: "WORTH IT",
    verdict_summary: "Test summary",
    pros: ["Good gameplay"],
    cons: ["Short"],
    monetization: "Paid",
    performance_notes: "",
    monetization_notes: "",
    steam_url: null,
    play_store_url: null,
    review_count: 5000,
    user_score: 85,
    featured: false,
    trending: false,
    created_at: "2025-01-01T00:00:00Z",
    updated_at: "2025-01-01T00:00:00Z",
    rawg_id: 1,
    steam_app_id: 12345,
    price_current: null,
    price_currency: "USD",
    price_lowest: null,
    price_deal_url: null,
    is_free: false,
    current_players: null,
    peak_players_24h: null,
    trailer_url: null,
    trailer_thumbnail: null,
    igdb_id: null,
    igdb_url: null,
    igdb_rating: null,
    igdb_summary: null,
    wikipedia_url: null,
    wikipedia_excerpt: null,
    metacritic_url: null,
    website_url: null,
    reddit_url: null,
    cheapshark_id: null,
    steam_rating_label: null,
    rawg_metacritic: null,
    rawg_rating: null,
    score_source: "steam",
    hltb_main: null,
    hltb_extras: null,
    hltb_completionist: null,
    hltb_last_fetched: null,
    last_enriched_at: null,
    enrichment_sources: [],
    momentum: 0,
    players_updated_at: null,
    ...overrides,
  } as GameRow;
}

describe("mapGameRow", () => {
  it('keeps Zeus + Poseidon tied to the city-building edition and preserves its Steam score', () => {
    const photo = 'https://images.igdb.com/igdb/image/upload/t_screenshot_big/sczfz5.jpg';
    const record = makeGameRow({ id: 'f0d0773a-dd03-4ea8-bdeb-a2ccf24b457f', slug: 'zeus-poseidon', title: 'Zeus + Poseidon',
      rawg_id: 15446, steam_app_id: 566050, igdb_id: 370810, igdb_url: 'https://www.igdb.com/games/garden', igdb_rating: 67,
      description: 'Enter a divine garden where passion ignites with Greek gods.', screenshots: [photo],
      verdict_score: 93, user_score: 96, confidence: 0.683 });
    const game = mapGameRow(record);
    expect(game.description).toContain('Poseidon: Master of Atlantis');
    expect(game.screenshots).toHaveLength(4);
    expect(game.screenshots.every(url => url.includes('/steam/apps/566050/'))).toBe(true);
    expect(game.igdbUrl).toBeUndefined();
    expect(game.igdbRating).toBeUndefined();
    expect(game.score).toBe(93);
    expect(game.userScore).toBe(96);
    expect(mapGameRow({ ...record, steam_app_id: 42 }).screenshots).toEqual([photo]);
    expect(hasConflictingIgdbIdentity(566050, 370810)).toBe(true);
    expect(hasConflictingIgdbIdentity(566050, 370811)).toBe(false);
  });
  it('fences the two conflicting Breach providers without reassigning the stored identity', () => {
    const screenshot = 'https://images.igdb.com/igdb/image/upload/t_screenshot_big/zy6wmcbo8nmbgtd53dyr.jpg';
    const record = makeGameRow({ id: 'ff757ca3-a853-4e9a-8056-5e8ea96cc21f', slug: 'breach', title: 'Breach',
      steam_app_id: 421650, steam_url: 'https://store.steampowered.com/app/421650/',
      igdb_id: 251831, igdb_url: 'https://www.igdb.com/games/breach--4', igdb_rating: 60,
      header_image: screenshot, screenshots: [screenshot], description: 'Challenge your friends or other players in the world in a dynamic duel.',
      verdict_score: 51, user_score: 50 });
    const game = mapGameRow(record);
    expect(game).toMatchObject({ id: record.id, score: 51, headerImage: '', screenshots: [] });
    expect(game.description).toContain('edition represented by this catalogue entry is still being verified');
    expect(game.steamAppId).toBeUndefined();
    expect(game.igdbUrl).toBeUndefined();
    expect(game.igdbRating).toBeUndefined();
    expect(hasConflictingIgdbIdentity(421650, 251831)).toBe(true);
    expect(mapGameRow({ ...record, is_featured_manual: true }).screenshots).toEqual([screenshot]);
    expect(mapGameRow({ ...record, steam_app_id: 72300 }).igdbUrl).toBe(record.igdb_url);
  });
  it.each([6,7])('does not call a %i-vote fallback score a definitive SKIP after launch',review_count=>{
    const row=makeGameRow({score:29,verdict_score:29,confidence:0.05,review_count,user_score:null,
      steam_total_count:null,critic_score:null,critic_source_count:0,igdb_rating:null,rawg_metacritic:null,score_source:'rawg',rawg_rating:3.17});
    expect(mapGameRow(row)).toMatchObject({score:0,verdictScore:undefined,verdictLabel:'NOT YET RATED',isProvisional:false});
    expect(mapGameRow({...row,critic_score:84,critic_source_count:1}).score).toBe(29);
  });
  it('rejects stale upcoming prose after a verified full release without rewriting provider text',()=>{
    expect(mapGameRow(makeGameRow({release_status:'released',description:'Test Game is an upcoming adventure game.',
      igdb_summary:'Test Game is an adventure about exploration.'})).description).toBe('Test Game is an adventure about exploration.');
  });

  describe("legacy provider descriptions", () => {
    const upcomingDescription = "Test Game is an upcoming adventure game. It is set to release on May 22, 2026.";
    const providerSummary = "Explore the city and discover its secrets in a new adventure.";
    const row = makeGameRow({
      release_status: null,
      release_date: "2026-05-22",
      is_provisional: false,
      steam_total_count: 6824,
      description: upcomingDescription,
      igdb_summary: providerSummary,
    });

    it("prefers the stored alternative for a playable legacy game without changing its release status", () => {
      expect(mapGameRow(row)).toMatchObject({ description: providerSummary, releaseStatus: undefined });
    });

    it.each<Partial<GameRow>>([
      { release_status: "upcoming" },
      { release_status: "announced" },
      { release_status: "cancelled" },
      { release_status: "early_access" },
      { tags: ["Early Access"] },
      { is_provisional: true },
      { verdict_label: "COMING SOON" },
      { release_date: "2099-01-01" },
      { steam_total_count: null },
    ])("keeps the overview when playability evidence is missing or contradicted (%j)", (overrides) => {
      expect(mapGameRow({ ...row, ...overrides }).description).toBe(upcomingDescription);
    });

    it("omits stale prose when a card only projects the primary overview", () => {
      expect(mapGameRow({ ...row, igdb_summary: null }).description).toBe("");
    });

    it.each([null, "released"])("retains an authored overview mentioning an upcoming expansion (%s)", (release_status) => {
      const description = "Test Game is an adventure. There is an upcoming expansion.";
      expect(mapGameRow({ ...row, release_status, description }).description).toBe(description);
    });

    it("ignores a mismatched provider overview and uses the matching source", () => {
      const overview = "Test Game is a 2026 adventure game.";
      expect(mapGameRow({ ...row, igdb_summary: "Other Game is a strategy game.", wikipedia_excerpt: overview }).description).toBe(overview);
    });
  });

  it('honors verified full release over stale provisional and Coming Soon flags',()=>{
    expect(mapGameRow(makeGameRow({release_status:'released',is_provisional:true,verdict_label:'COMING SOON'})))
      .toMatchObject({score:85,isProvisional:false,verdictLabel:'WORTH IT'});
  });
  it('keeps cancelled games distinct from upcoming games and suppresses review badges',()=>{
    expect(mapGameRow(makeGameRow({release_status:'cancelled',release_date:'2099-12-31'})))
      .toMatchObject({score:0,verdictLabel:'CANCELLED',trendingReason:undefined});
  });
  it('does not turn missing legacy ratings into a Bayesian prior or an upcoming game',()=>{
    for(const score of [0,Number.NaN]){
      expect(mapGameRow(makeGameRow({score,review_count:4,user_score:null,steam_app_id:null})))
        .toMatchObject({score:0,verdictLabel:'NOT YET RATED',isProvisional:false});
    }
  });
  it('does not combine an explicitly unreleased state with a just-released badge',()=>{
    const game=mapGameRow(makeGameRow({release_date:new Date().toISOString().slice(0,10),release_status:'upcoming'}));
    expect(game.verdictLabel).toBe('COMING SOON');expect(game.trendingReason).toBeUndefined();
  });
  it('distinguishes a just-launched game awaiting reviews from an explicitly unreleased game',()=>{
    const today=new Date().toISOString().slice(0,10);
    const fresh=makeGameRow({release_date:today,review_count:0,is_provisional:true,verdict_label:'COMING SOON'});
    expect(mapGameRow(fresh)).toMatchObject({verdictLabel:'JUST RELEASED',score:0,isProvisional:false});
    expect(mapGameRow({...fresh,release_status:'upcoming'})).toMatchObject({verdictLabel:'COMING SOON',score:0,isProvisional:true});
  });
  it('preserves the adjusted Verdict separately from an IGDB critic average',()=>{
    const game=mapGameRow(makeGameRow({release_date:new Date().toISOString().slice(0,10),
      review_count:104,steam_app_id:null,verdict_score:77,confidence:0.245543,
      score_source:'igdb',igdb_rating:98,critic_score:98,critic_source_count:1}));
    expect(game.score).toBe(77);expect(game.criticScore).toBe(98);expect(game.verdictLabel).toBe('WORTH IT');
  });
  // ── Confidence-weighted scoring ──

  it("a 2-review 100% game must not outrank a 50K-review 95% game", () => {
    const tinyReview = mapGameRow(makeGameRow({ score: 100, review_count: 2 }));
    const massiveReview = mapGameRow(makeGameRow({ score: 95, review_count: 50000 }));
    // The massive-review game should have a higher display score due to Bayesian smoothing
    expect(massiveReview.score).toBeGreaterThan(tinyReview.score);
  });

  it("Bayesian smoothing pulls tiny-sample scores toward prior", () => {
    const game = mapGameRow(makeGameRow({ score: 100, review_count: 4 }));
    // With 4 reviews and Bayesian prior of 75 with weight 50:
    // (100*4 + 75*50) / (4+50) = (400 + 3750) / 54 ≈ 77
    expect(game.score).toBeLessThan(80);
    expect(game.score).toBeGreaterThan(70);
  });

  it("games with 50+ reviews use raw score without smoothing", () => {
    const game = mapGameRow(makeGameRow({ score: 92, review_count: 100 }));
    expect(game.score).toBe(92);
  });

  // ── Future release mapping ──

  it("future-dated game always maps to COMING SOON", () => {
    const futureDate = new Date();
    futureDate.setFullYear(futureDate.getFullYear() + 1);
    const game = mapGameRow(makeGameRow({
      release_date: futureDate.toISOString().slice(0, 10),
      score: 85,
      review_count: 0,
    }));
    expect(game.verdictLabel).toBe("COMING SOON");
    expect(game.score).toBe(0);
  });

  it("future-dated game never gets WORTH IT or MUST PLAY", () => {
    const futureDate = new Date();
    futureDate.setMonth(futureDate.getMonth() + 3);
    const game = mapGameRow(makeGameRow({
      release_date: futureDate.toISOString().slice(0, 10),
      score: 95,
      review_count: 0,
      verdict_label: "MUST PLAY",
    }));
    expect(game.verdictLabel).toBe("COMING SOON");
    expect(game.verdictLabel).not.toBe("MUST PLAY");
    expect(game.verdictLabel).not.toBe("WORTH IT");
  });

  // ── 0-review games ──

  it("an old game with no rating evidence is unrated rather than coming soon", () => {
    const game = mapGameRow(makeGameRow({
      score: 80,
      review_count: 0,
      release_date: "2025-06-01",
    }));
    expect(game.verdictLabel).toBe("NOT YET RATED");
    expect(game.score).toBe(0);
  });

  // ── Verdict summary consistency ──

  it("verdict summary matches display score tier, not raw ingest score", () => {
    // A game with raw 100 score but only 4 reviews gets Bayesian-smoothed to ~77
    const game = mapGameRow(makeGameRow({
      title: "Duck the Miner",
      score: 100,
      review_count: 4,
      genres: ["Adventure", "Indie"],
      verdict_summary: "Duck the Miner is an exceptional Adventure/Indie experience that sets a new standard.",
    }));
    // Score should be smoothed to ~77 (WORTH IT tier), not 100 (MUST PLAY tier)
    expect(game.score).toBeLessThan(80);
    // Summary should NOT say "exceptional" for a 77-score game
    expect(game.verdictSummary).not.toContain("exceptional");
    expect(game.verdictSummary).not.toContain("masterclass");
  });

  it("summarizes rating evidence without inventing a qualitative review", () => {
    const game = mapGameRow(makeGameRow({
      title: "Baldurs Gate III",
      score: 97,
      review_count: 800000,
      genres: ["Adventure", "RPG"],
    }));
    expect(game.score).toBe(97);
    expect(game.verdictSummary).toContain('97/100');
    expect(game.verdictSummary).not.toMatch(/masterclass|near-perfect|exceptional/);
  });

  it('removes exact generated tag claims while preserving authored prose and evidence',()=>{
    const game=mapGameRow(makeGameRow({pros:['Rich open world to explore','Outstanding soundtrack','An authored observation'],
      cons:['No significant drawbacks reported','An authored caveat']}));
    expect(game.pros).toEqual(['An authored observation']);
    expect(game.cons).toEqual(['An authored caveat']);
  });

  // ── Review count formatting (sanitizePros) ──

  it("fixes legacy '0K reviews' text in pros", () => {
    const game = mapGameRow(makeGameRow({
      review_count: 91,
      pros: ["Overwhelmingly Positive on Steam (100% positive from 0K reviews)"],
    }));
    expect(game.pros[0]).not.toContain("0K reviews");
    expect(game.pros[0]).toContain("91 reviews");
  });

  it("formats review counts correctly for various magnitudes", () => {
    // <1000 → plain number
    const small = mapGameRow(makeGameRow({
      review_count: 4,
      pros: ["Very Positive on Steam (100% positive from 0K reviews)"],
    }));
    // 4-review game is provisional (0 reviews mapped to COMING SOON), but pros are still sanitized
    expect(small.pros[0]).toContain("4 reviews");

    // >=1000 <10000 → X.XK
    const medium = mapGameRow(makeGameRow({
      review_count: 5341,
      pros: ["Overwhelmingly Positive on Steam (99% positive from 0K reviews)"],
    }));
    expect(medium.pros[0]).toContain("5.3K reviews");

    // >=10000 → XK
    const large = mapGameRow(makeGameRow({
      review_count: 185015,
      pros: ["Overwhelmingly Positive on Steam (98% positive from 0K reviews)"],
    }));
    expect(large.pros[0]).toContain("185K reviews");
  });

  // ── Provisional state ──

  it("is_provisional flag forces COMING SOON", () => {
    const game = mapGameRow(makeGameRow({
      score: 90,
      review_count: 1000,
      is_provisional: true,
    } as Partial<GameRow>));
    expect(game.verdictLabel).toBe("COMING SOON");
    expect(game.score).toBe(0);
  });

  // ── JUST RELEASED state ──

  it("recently released game with few reviews shows JUST RELEASED, not a fake verdict", () => {
    // Crimson Desert scenario: released 5 days ago, only 6 reviews in DB (stale enrichment)
    const fiveDaysAgo = new Date();
    fiveDaysAgo.setDate(fiveDaysAgo.getDate() - 5);
    const game = mapGameRow(makeGameRow({
      title: "Crimson Desert",
      score: 76,
      review_count: 6,
      release_date: fiveDaysAgo.toISOString().slice(0, 10),
      score_source: "igdb",
    }));
    expect(game.verdictLabel).toBe("JUST RELEASED");
    expect(game.score).toBe(0);
    expect(game.verdictSummary).toContain("just launched");
  });

  it("recently released game with enough reviews gets a real verdict", () => {
    // Game released 3 days ago but already has 500 reviews — enrichment worked fine
    const threeDaysAgo = new Date();
    threeDaysAgo.setDate(threeDaysAgo.getDate() - 3);
    const game = mapGameRow(makeGameRow({
      title: "Well-Enriched Game",
      score: 92,
      review_count: 500,
      confidence: 0.6,
      release_date: threeDaysAgo.toISOString().slice(0, 10),
      score_source: "steam",
    }));
    expect(game.verdictLabel).toBe("MUST PLAY");
    expect(game.score).toBe(92);
  });

  it('caps legacy recommendations when confidence is missing and rejects invalid stored verdicts', () => {
    const row = makeGameRow({ score: 95, review_count: 500, confidence: 1.2, verdict_score: 153 });
    expect(mapGameRow(row)).toMatchObject({ score: 95, verdictLabel: 'WORTH IT', confidence: 0 });
  });

  it("rejects wrong-franchise description text and falls back to the matching summary", () => {
    const game = mapGameRow(makeGameRow({
      title: "Monster Train 2",
      slug: "monster-train-2",
      description: "Monster Train is a roguelike deck-building game developed by American studio Shiny Shoe and published by Good Shepherd Entertainment.",
      igdb_summary: "Monster Train 2 expands the deckbuilding roguelike formula with new clans, runs, and strategic layers.",
      wikipedia_excerpt: "Monster Train is a roguelike deck-building game released in 2020.",
    }));

    expect(game.description).toBe("Monster Train 2 expands the deckbuilding roguelike formula with new clans, runs, and strategic layers.");
    expect(game.description).not.toContain("Monster Train is a roguelike deck-building game");
  });

  it("game released 20 days ago with few reviews gets a real verdict (past JUST RELEASED window)", () => {
    const twentyDaysAgo = new Date();
    twentyDaysAgo.setDate(twentyDaysAgo.getDate() - 20);
    const game = mapGameRow(makeGameRow({
      title: "Older Release",
      score: 80,
      review_count: 8,
      release_date: twentyDaysAgo.toISOString().slice(0, 10),
    }));
    // Past the 14-day window, so it gets a real verdict even with few reviews
    expect(game.verdictLabel).not.toBe("JUST RELEASED");
    expect(game.verdictLabel).not.toBe("COMING SOON");
  });
});
