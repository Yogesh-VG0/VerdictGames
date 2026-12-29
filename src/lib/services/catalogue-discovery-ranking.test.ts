import { afterEach, describe, expect, it, vi } from "vitest";
import type { GameRow } from "@/lib/supabase/types";
import { catalogueRankingTerms } from './catalogue-search-ranking';
import { getCatalogueUpcomingTiming, rankCatalogueCohort } from "./catalogue-discovery-ranking";

function game(overrides: Partial<GameRow> = {}): GameRow {
  return {
    id: "game",
    slug: "game",
    title: "Example Game",
    description: "Explore a sprawling world in this adventure game.",
    release_date: "2026-10-01",
    release_status: "released",
    cover_image: "https://images.igdb.com/example.jpg",
    genres: ["Adventure"],
    platforms: ["PC"],
    tags: [],
    developer: "Example Studio",
    created_at: "2026-10-02T00:00:00Z",
    steam_app_id: 12345,
    steam_total_count: 7500,
    review_count: 7500,
    score: 94,
    verdict_score: 94,
    confidence: 0.9,
    ...overrides,
  } as GameRow;
}

it('allows text lookup of the itch record without ranking it by commercial reviews',()=>{
  const row={...game({slug:'deltarune-itch',title:'Deltarune (itch)',steam_app_id:1671210,
    release_date:'2018-10-30',review_count:96223}),explore_primary_safe:true};
  const compact = { ...row, slug: undefined, id: 'eb9802ad-b53e-4a0b-8cff-c811ab200fe5' };
  expect(catalogueRankingTerms(compact, observedNow).slice(0, 2)).toEqual([0, 0]);
  expect(catalogueRankingTerms({ ...compact, id: 'separate' }, observedNow)[0]).toBeGreaterThan(0);
  expect(catalogueRankingTerms({ ...compact, steam_app_id: 1690940 }, observedNow)[0]).toBeGreaterThan(0);
  expect(catalogueRankingTerms(row,observedNow).slice(0,2)).toEqual([0,0]);
  expect(catalogueRankingTerms({...row,slug:'deltarune'},observedNow)[0]).toBeGreaterThan(0);
  expect(rankCatalogueCohort([row],{query:'deltarune',sort:'relevance'},true,observedNow)).toHaveLength(1);
  for(const sort of ['relevance','top-rated','trending'] as const)
    expect(rankCatalogueCohort([row],{query:'',sort},true,observedNow)).toEqual([]);
});

it("keeps reviewed software out even with a stale primary classification", () => {
  const row = { ...game({ title: "Wallpaper Engine", steam_app_id: 431960 }), explore_primary_safe: true };
  const state = { query: "wallpaper engine", sort: "relevance" } as const;
  expect(rankCatalogueCohort([row], state, true, observedNow)).toEqual([]);
  expect(rankCatalogueCohort([{ ...row, steam_app_id: 200 }], state, true, observedNow)).toHaveLength(1);
});

const observedNow = Date.parse("2026-11-26T12:00:00Z");

describe("catalogue ranking clock", () => {
  afterEach(() => vi.useRealTimers());

  it("uses the snapshot date for Upcoming and Newest release eligibility", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2035-01-01T00:00:00Z"));
    const future = game({ release_date: "2026-12-01", release_status: null });
    const confirmed = game({ release_date: "2026-12-01" });

    expect(rankCatalogueCohort([future], { query: "", sort: "upcoming" }, false, observedNow)).toEqual([future]);
    expect(rankCatalogueCohort([confirmed], { query: "", sort: "newest" }, false, observedNow)).toEqual([]);
  });

  it("uses the snapshot date for player freshness and release age", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2035-01-01T00:00:00Z"));
    const recentlyActive = game({
      current_players: 1200,
      players_updated_at: "2026-11-26T10:00:00Z",
    });
    const stale = { ...recentlyActive, players_updated_at: "2026-11-25T10:00:00Z" };

    expect(rankCatalogueCohort([recentlyActive], { query: "", sort: "top-rated" }, false, observedNow))
      .toEqual([recentlyActive]);
    expect(rankCatalogueCohort([stale], { query: "", sort: "top-rated" }, false, observedNow)).toEqual([]);
    expect(rankCatalogueCohort([stale], { query: "", sort: "recently-added" }, false, observedNow)).toEqual([stale]);
  });

  it("uses the same clock to resolve canonical search representatives", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2035-01-01T00:00:00Z"));
    const older = game({ id: "older", release_date: "2023-10-01", verdict_score: 94 });
    const newer = game({ id: "newer", release_date: "2026-10-01", verdict_score: 84 });

    expect(rankCatalogueCohort([older, newer], { query: "Example Game", sort: "relevance" }, false, observedNow))
      .toEqual([newer]);
  });

  it("sorts release windows before unknown dates without turning placeholders into exact dates", () => {
    const period = game({ id: "window", title: "Year Window", steam_app_id: null, release_date: "2027-12-31", release_status: "upcoming" });
    const day = game({ id: "day", title: "Dated Release", steam_app_id: null, release_date: "2027-01-20", release_status: "upcoming" });
    const earlyAccess = game({ id: "early", title: "Early World", steam_app_id: null, release_date: "2026-01-20", release_status: "early-access" });
    const tba = game({ id: "tba", title: "Unknown Date", steam_app_id: null, release_date: "2027-01-10", release_status: "tba" });
    const cancelled = game({ id: "cancelled", title: "Cancelled Project", steam_app_id: null, release_date: "2027-01-20", release_status: "cancelled" });
    const rows = [earlyAccess, cancelled, day, tba, period];

    expect(rankCatalogueCohort(rows, { query: "", sort: "upcoming" }, false, observedNow))
      .toEqual([day, period, earlyAccess, tba]);
    expect(getCatalogueUpcomingTiming(period, new Date(observedNow))).toEqual({ precision: "year", value: "2027" });
    expect(getCatalogueUpcomingTiming(tba, new Date(observedNow))).toEqual({ precision: "tba" });
  });
});

it('keeps released titles searchable when the 14-day zero-review discovery window elapses', () => {
  const row = game({ title: 'Hidden Streets', slug: 'hidden-streets', release_date: '2026-12-09',
    steam_total_count: 0, review_count: 0, verdict_score: 0, score: 0, confidence: 0 });
  const state = { query: 'Hidden Streets', sort: 'relevance' } as const;
  for (const instant of ['2026-12-23T23:59:59Z', '2026-12-24T00:00:00Z', '2027-01-01T00:00:00Z']) {
    expect(rankCatalogueCohort([row], state, false, Date.parse(instant))).toEqual([row]);
  }
  const now=Date.parse('2026-12-24T00:00:00Z');
  expect(rankCatalogueCohort([row], {...state,query:''}, false, now)).toEqual([]);
  expect(rankCatalogueCohort([row], {...state,sort:'top-rated'}, false, now)).toEqual([]);
  expect(rankCatalogueCohort([{...row, is_provisional:true}], state, false, now)).toEqual([]);
});
