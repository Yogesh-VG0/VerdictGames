/**
 * Regression tests for mapGameRow and related scoring/formatting logic.
 * Covers the exact failure modes found during the March 2026 audit.
 */

import { describe, it, expect } from "vitest";
import { mapGameRow } from "./mappers";
import type { GameRow } from "../supabase/types";
import { hasConflictingIgdbIdentity } from '../utils/reviewed-game-metadata.mjs';
import { isLegacySharedSteamListing } from '../utils/steam-identity.mjs';

it('keeps the DELTARUNE itch record addressable without inheriting the commercial Steam evidence', () => {
  const row=makeGameRow({slug:'deltarune-itch',title:'Deltarune (itch)',rawg_id:667350,
    release_date:'2018-10-30', steam_app_id:1671210,steam_url:'https://store.steampowered.com/app/1671210/',
    review_count:96223,steam_total_count:98151,steam_positive_count:95261,score_source:'steam',
    score:93,verdict_score:93,critic_score:81,user_score:99,community_score:98,current_players:400,
    price_current:2499,price_lowest:1999,price_currency:'USD',price_deal_url:'https://example.org/',
    monetization:'Paid',is_free:false,trending:true,enrichment_sources:['rawg','steam','cheapshark']});
  const game=mapGameRow(row);
  expect(game.enrichmentSources).toEqual(['rawg']);
  expect(game.trending).toBe(false);
  expect(game).toMatchObject({id:row.id,slug:row.slug,title:row.title,releaseDate:'2018-10-30',
    verdictLabel:'NOT YET RATED',score:0,reviewCount:0,monetization:'Unknown'});
  for(const field of [game.verdictScore,game.confidence,game.communityScore,game.userScore,game.criticScore,
    game.steamAppId,game.steamUrl,game.steamReviewCount,game.currentPlayers,game.priceCurrent,game.priceLowest,
    game.priceDealUrl,game.priceCurrency,game.isFree,game.scoreSource,game.trendingReason]) expect(field).toBeUndefined();
  expect(mapGameRow({...row,score_source:''}).score).toBe(0);
  expect(mapGameRow({...row,slug:'deltarune'})).toMatchObject({score:93,steamAppId:1671210,priceCurrent:2499});
  expect(isLegacySharedSteamListing('deltarune-itch',1690940)).toBe(false);
  expect(row.steam_app_id).toBe(1671210);
  const stale={...row,website_url:'',description:'Here to download the game? Download Chapter 1 & 2 for free. Chapters 3-5 are now in development'};
  expect(mapGameRow(stale)).toMatchObject({websiteUrl:'https://tobyfox.itch.io/deltarune',
    description:expect.stringContaining('Chapters 1 and 2')});
  expect(mapGameRow({...stale,is_featured_manual:true}).description).toContain('Here to download');
  expect(mapGameRow({...stale,description:'Updated overview.'}).description).toBe('Updated overview.');
});

it('retains the original Knockout City identity without advertising its removed Steam offer', () => {
  const row = makeGameRow({id:'55ef4fdd-01c6-414f-bdd5-938417c60ccc', slug:'knockout-city',
    steam_app_id:1301210, steam_url:'https://store.steampowered.com/app/1301210/',
    monetization:'Free', is_free:true, price_current:0, price_lowest:0, price_deal_url:'https://example.org/'});
  const game = mapGameRow(row);
  expect(game.steamAppId).toBe(1301210);
  expect(game.steamOfferRemoved).toBe(true);
  expect(game.monetization).toBe('Unknown');
  for (const value of [game.isFree, game.priceCurrent, game.priceLowest, game.priceDealUrl, game.steamUrl])
    expect(value).toBeUndefined();
  for (const change of [{slug:'edition'}, {steam_app_id:1}, {id:'another'}])
    expect(mapGameRow({...row,...change}).isFree).toBe(true);
});

it('fences the unavailable Lunistice Steam mapping while leaving the verified app eligible', () => {
  expect(isLegacySharedSteamListing('lunistice', 1327120)).toBe(true);
  expect(isLegacySharedSteamListing('lunistice', 1701800)).toBe(false);
  expect(isLegacySharedSteamListing('aphelion', 1308630)).toBe(true);
  expect(isLegacySharedSteamListing('aphelion', 1966410)).toBe(false);
  expect(isLegacySharedSteamListing('skull-and-bones', 370010)).toBe(true);
  expect(isLegacySharedSteamListing('skull-and-bones', 2853730)).toBe(false);
});

it.each([
  ['marble-madness', 2963370],
  ['ninja', 2488180],
])('removes unrelated Steam attribution for %s', (slug, appId) => {
  const game = mapGameRow(makeGameRow({ slug, steam_app_id: appId, steam_total_count: 2, current_players: 12 }));
  expect(game.steamAppId).toBeUndefined();
  expect(game.steamReviewCount).toBeUndefined();
  expect(game.currentPlayers).toBeUndefined();
});

it.each([
  ['deus-ex-human-revolution', 'deus-ex-human-revolution-directors-cut', 238010],
  ['castlevania-lords-of-shadow', 'castlevania-lords-of-shadow-ultimate-edition', 234080],
  ['batman-arkham-city', 'batman-arkham-city-game-of-the-year-edition', 200260],
  ['chrono-trigger-hd', 'chrono-trigger', 613830],
  ['999-nine-hours-nine-persons-nine-doors', 'zero-escape-the-nonary-games', 477740],
  ['shin-megami-tensei-iii-nocturne', 'shin-megami-tensei-iii-nocturne-hd-remaster', 1413480],
  ['destiny-2-shadowkeep', 'destiny-2', 1085660],
  ['halo-combat-evolved', 'halo-combat-evolved-anniversary', 1064221],
  ['marvels-spider-man', 'marvels-spider-man-remastered', 1817070],
  ['ghost-of-tsushima', 'ghost-of-tsushima-directors-cut', 2215430],
  ['control', 'control-ultimate-edition', 870780],
])('attributes Steam reviews and activity to the exact edition of %s', (base, edition, appId) => {
  const row = makeGameRow({
    slug: base, steam_app_id: appId, steam_url: `https://store.steampowered.com/app/${appId}/`,
    steam_total_count: 300, current_players: 12, players_updated_at: '2026-12-08T00:00:00Z',
  });
  const mismatched = mapGameRow(row);
  expect(mismatched.steamAppId).toBeUndefined();
  expect(mismatched.steamUrl).toBeUndefined();
  expect(mismatched.steamReviewCount).toBeUndefined();
  expect(mismatched.currentPlayers).toBeUndefined();
  expect(mismatched.playersUpdatedAt).toBeUndefined();
  expect(mapGameRow({ ...row, slug: edition })).toMatchObject({
    steamAppId: appId, steamUrl: row.steam_url, steamReviewCount: 300, currentPlayers: 12,
    playersUpdatedAt: row.players_updated_at,
  });
});

it.each([
  ['metro-exodus-enhanced-edition', 'metro-exodus', 412020],
  ['nierautomata-game-of-the-yorha-edition', 'nierautomata', 524220],
])('keeps the shared Steam offer for %s while isolating base-game data', (edition, baseGame, appId) => {
  const row = makeGameRow({
    slug: edition, steam_app_id: appId, steam_url: `https://store.steampowered.com/app/${appId}`,
    steam_total_count: 300, current_players: 12, players_updated_at: '2026-12-08T00:00:00Z',
  });
  const game = mapGameRow(row);
  expect(game.steamUrl).toBe(row.steam_url);
  expect(game.steamAppId).toBeUndefined();
  expect(game.steamReviewCount).toBeUndefined();
  expect(game.currentPlayers).toBeUndefined();
  expect(game.playersUpdatedAt).toBeUndefined();
  expect(mapGameRow({ ...row, steam_url: 'https://store.steampowered.com/app/123/' }).steamUrl).toBeUndefined();
  expect(mapGameRow({ ...row, slug: baseGame })).toMatchObject({
    steamAppId: appId, steamReviewCount: 300, currentPlayers: 12, playersUpdatedAt: row.players_updated_at,
  });
});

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

it('withholds the unverified edition blend and generated Steam evidence while preserving the base game', () => {
  const row = makeGameRow({
    slug: 'destiny-2-shadowkeep', steam_app_id: 1085660, score_source: 'steam',
    score: 76, verdict_score: 76, confidence: 0.8, community_score: 77,
    critic_score: 83, review_count: 645037, steam_total_count: 645037, user_score: 77,
    pros: ['Mostly Positive Steam reviews (77% positive)', 'Highly rated by 445 players', 'Editorial note'],
  });
  expect(mapGameRow(row)).toMatchObject({
    score: 0, verdictScore: undefined, verdictLabel: 'NOT YET RATED', confidence: undefined,
    communityScore: undefined, scoreSource: undefined, reviewCount: 0, steamAppId: undefined,
    steamReviewCount: undefined, criticScore: 83, pros: ['Editorial note'],
  });
  expect(mapGameRow({ ...row, slug: 'destiny-2' })).toMatchObject({
    score: 76, verdictScore: 76, confidence: 0.8, communityScore: 77,
    scoreSource: 'steam', reviewCount: 645037, steamAppId: 1085660, steamReviewCount: 645037,
  });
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

it('limits the exact YoRHa edition to the announced platforms and keeps the shared AppID fenced', () => {
  const row = makeGameRow({
    id: '0762ef80-12f5-4d10-b7ae-d5f4780d7f56', slug: 'nierautomata-game-of-the-yorha-edition', steam_app_id: 524220,
    platforms: ['PlayStation 4', 'Xbox Series X|S', 'Xbox One', 'Nintendo Switch', 'PC'],
  });
  const game = mapGameRow(row);
  expect(game.platforms).toEqual(['PlayStation 4', 'PC']);
  expect(game.steamAppId).toBeUndefined();
  expect(mapGameRow({ ...row, slug: 'nierautomata' }).platforms).toEqual(row.platforms);
});

/** Minimal valid GameRow factory for testing */
it('preserves the saved alias identity without recycling the owner Steam count or rating',()=>{
  const game = mapGameRow(makeGameRow({id:'9ebd98b8-90e7-4ed5-8cc4-dc7a67267bf6', slug:'helldivers-ii',
    title:'Helldivers II', steam_app_id:553850, review_count:1120695, score_source:'steam',
    steam_total_count:1120695, verdict_score:77, release_date:'2024-02-08', release_status:'released'}));
  expect(game.slug).toBe('helldivers-ii');
  expect(game.score).toBe(0);
  expect(game.steamReviewCount).toBeUndefined();
  expect(game.reviewCount).toBe(0);
});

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
  it('corrects the exact Here Be Dragons projection without borrowing Dragon Quest evidence', () => {
    const wrongCover = 'https://images.igdb.com/igdb/image/upload/t_cover_big_2x/co1x9d.jpg';
    const wrongScreenshot = 'https://images.igdb.com/igdb/image/upload/t_screenshot_big/nayznw6sfymbpnozvbbc.jpg';
    const row = makeGameRow({ id: '04356713-ddaa-43d7-894f-cb09a0f65c00', slug: 'here-be-dragons', title: 'Here Be Dragons',
      steam_app_id: 945680, rawg_id: 244820, igdb_id: 11667, igdb_rating: 84, critic_score: 84, critic_source_count: 1,
      release_date: '2017-07-29', igdb_url: 'https://www.igdb.com/games/dragon-quest-xi-echoes-of-an-elusive-age',
      description: 'Dragon Quest XI continues the gameplay of previous games.', cover_image: wrongCover,
      header_image: wrongScreenshot, screenshots: [wrongScreenshot], score: 70, verdict_score: 70, confidence: 0.6254721,
      score_source: 'steam', review_count: 154, steam_total_count: 154, community_score: 61 });
    const game = mapGameRow(row);
    expect(game).toMatchObject({ id: row.id, slug: row.slug, steamAppId: 945680, releaseDate: '2020-01-30',
      score: 62, communityScore: 61, coverImage: expect.stringContaining('/apps/945680/'),
      headerImage: expect.stringContaining('/apps/945680/'), screenshots: [expect.stringContaining('/apps/945680/')] });
    expect(game.description).toContain('satirical turn-based strategy');
    expect(game.igdbUrl).toBeUndefined();
    expect(game.igdbRating).toBeUndefined();
    expect(game.criticScore).toBeUndefined();
    expect(mapGameRow({ ...row, id: '08ce6ecc-4039-45da-9032-8fde240d2c3c' }).coverImage).toBe(wrongCover);
    expect(mapGameRow({ ...row, igdb_id: 110355 }).releaseDate).toBe(row.release_date);
    expect(mapGameRow({ ...row, igdb_id: undefined as never }).coverImage).toBe(game.coverImage);
    expect(hasConflictingIgdbIdentity(945680, 11667)).toBe(true);
    expect(hasConflictingIgdbIdentity(945680, 110355)).toBe(false);
    expect(hasConflictingIgdbIdentity(742120, 11667)).toBe(false);
  });

  it('fences Desert Island 64 evidence using the exact RAWG identity with no saved Steam mapping', () => {
    const screenshot = 'https://images.igdb.com/igdb/image/upload/t_screenshot_big/sckp1x.jpg';
    const row = makeGameRow({ id: '284ae49b-a265-4a21-ba85-d5733acf977b', slug: 'under-the-island', title: 'Under The Island',
      rawg_id: 1015880, igdb_id: 231508, igdb_url: 'https://www.igdb.com/games/desert-island-64', steam_app_id: null,
      description: 'Desert Island 64 (also known as Super Real Island) was a simulation RPG.',
      header_image: screenshot, screenshots: [screenshot] });
    expect(mapGameRow(row)).toMatchObject({ headerImage: expect.stringContaining('/apps/1583520/'),
      screenshots: [expect.stringContaining('/apps/1583520/')], description: expect.stringContaining('Seashell Island') });
    expect(mapGameRow(row).igdbUrl).toBeUndefined();
    expect(mapGameRow(row).steamAppId).toBeUndefined();
    expect(hasConflictingIgdbIdentity(null, 231508, 1015880)).toBe(true);
    expect(hasConflictingIgdbIdentity(null, 231508, 1015881)).toBe(false);
    expect(mapGameRow({ ...row, is_featured_manual: true }).screenshots).toEqual([screenshot]);
  });

  it('keeps The Park’s attributed Metacritic and authored overview when removing the wrong critic aggregate', () => {
    const description = 'The Park is a first-person psychological horror game developed by Funcom.';
    const row = makeGameRow({ id: '990f7c7b-9169-4d34-b146-2655e175125d', slug: 'the-park', title: 'The Park',
      rawg_id: 2487, steam_app_id: 402020, igdb_id: 1262, igdb_rating: 80, critic_score: 74, critic_source_count: 2,
      rawg_metacritic: 67, community_score: 68, score_source: 'steam', review_count: 3167, steam_total_count: 3167,
      description, cover_image: 'https://images.igdb.com/igdb/image/upload/t_cover_big_2x/co1v8x.jpg' });
    expect(mapGameRow(row)).toMatchObject({ description, criticScore: 67, rawgMetacritic: 67,
      communityScore: 68, score: 68, coverImage: expect.stringContaining('/apps/402020/') });
    expect(mapGameRow(row).igdbRating).toBeUndefined();
  });

  it('fixes Out of Line’s artwork and overview without altering its untainted Steam verdict', () => {
    const row = makeGameRow({ id: '780e0a40-ba27-45ce-9836-70d3a5962689', slug: 'out-of-line', title: 'Out of Line',
      rawg_id: 615092, steam_app_id: 1419290, igdb_id: 136636, critic_score: null, review_count: 232,
      verdict_score: 85, description: 'A vibrant world of colorful shapes awaits! Connect the dots.',
      cover_image: 'https://images.igdb.com/igdb/image/upload/t_cover_big_2x/co2exu.jpg' });
    expect(mapGameRow(row)).toMatchObject({ score: 85, coverImage: expect.stringContaining('/apps/1419290/'),
      description: expect.stringContaining('escape the factory') });
    expect(hasConflictingIgdbIdentity(1367420, 136636)).toBe(false);
  });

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

  it('removes legacy generated activity prose without dropping player observations or editorial text', () => {
    const observation = new Date().toISOString();
    const game = mapGameRow(makeGameRow({
      steam_app_id: 730,
      current_players: 480896,
      players_updated_at: observation,
      pros: ['Active community with 933,847 concurrent players', 'Healthy player count of 1\u202f024 concurrent',
        'The community organizes weekly tournaments'],
    }));
    expect(game.pros).toEqual(['The community organizes weekly tournaments']);
    expect(game.currentPlayers).toBe(480896);
    expect(game.playersUpdatedAt).toBe(observation);
  });

  it.each([4,91,5341,185015])('keeps %i scoring reviews out of generated Steam prose', count => {
    const game = mapGameRow(makeGameRow({ review_count: count, steam_total_count: 239,
      steam_app_id: 123456, pros: [
        "Overwhelmingly Positive on Steam (100% positive from 0K reviews)",
        "Very Positive on Steam (92% positive from 51K reviews)",
        "Critically acclaimed (97/100 critic average)",
        "The optional chapters reward exploration",
      ] }));
    expect(game.pros).toEqual(["The optional chapters reward exploration"]);
    expect(game.steamReviewCount).toBe(239);
  });

  it('filters historical tags only from a confirmed graduate without mutating evidence',()=>{
    const tags=['Co-op','Early Access','Early-access','Early_Access'];
    expect(mapGameRow(makeGameRow({release_status:'released',tags})).tags).toEqual(['Co-op']);
    expect(mapGameRow(makeGameRow({release_status:'early_access',tags})).tags).toEqual(tags);
    expect(tags).toHaveLength(4);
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
