import { compareUpcomingTiming } from './release-timing';
import { describe, expect, it, vi } from 'vitest';
import type { RawgListType } from '@/lib/api';
import { catalogueGameHref, selectCatalogueArtwork } from './artwork';
import { EXPLORE_GENRES, EXPLORE_MAX_PAGE, EXPLORE_PLATFORMS, exploreFilterKey, exploreSortOptions, parseExploreFilters } from './explore-filters';
import { CANONICAL_PLATFORMS } from './platform';
import { readFileSync } from 'node:fs';

const cases: RawgListType[] = ['best-of-year', 'popular-in-year', 'all-time', 'recent', 'genre'];
const read = (params: Record<string, string>, year = 2026) => parseExploreFilters(key => params[key] ?? null, year);

describe('Explore public filters', () => {
  it('defaults Best by Year to review volume and keeps explicit community ranking', () => {
    expect(read({type:'popular-in-year'})).toMatchObject({year:2025,sort:'popular'});
    expect(read({type:'popular-in-year',sort:'default'}).sort).toBe('default');
    expect(read({type:'popular-in-year',sort:'invalid'}).sort).toBe('popular');
  });
  it('defaults to RAWG on all-time platform and pagination routes even with Verdict charts enabled',()=>{
    const previous=process.env.NEXT_PUBLIC_VERDICT_CHARTS;
    try {
      process.env.NEXT_PUBLIC_VERDICT_CHARTS='1';
      const route={type:'all-time',page:'3',platform:'PlayStation 5'};
      expect(read(route)).toMatchObject({...route,page:3,sort:'default'});
      expect(read({...route,sort:'rating'}).sort).toBe('rating');
      expect(read({type:'popular-in-year',year:'2021'}).sort).toBe('popular');
    } finally {
      if(previous===undefined)delete process.env.NEXT_PUBLIC_VERDICT_CHARTS;
      else process.env.NEXT_PUBLIC_VERDICT_CHARTS=previous;
    }
  });
  it('bounds page density and separates server and client result keys', () => {
    expect(read({pageSize:'40'}).pageSize).toBe(40);
    for (const value of ['0','1000','-1','40.9','40e0']) expect(read({pageSize:value}).pageSize).toBe(20);
    expect(exploreFilterKey(read({pageSize:'40'}))).not.toBe(exploreFilterKey(read({})));
    expect(read({type:'recent',sort:'want-to-play'}).sort).toBe('default');
  });
  it('keeps the SQL validator aligned with the exact public platforms', () => {
    const migration = readFileSync('supabase/migrations/20261208215500_bound_explore_catalogue_sorts.sql', 'utf8');
    const allowed = migration.match(/p_platform NOT IN \(([^)]+)\)/)?.[1];
    const platforms = [...(allowed ?? '').matchAll(/'([^']*)'/g)].map(match => match[1]);
    expect(platforms.sort()).toEqual(['', ...CANONICAL_PLATFORMS].sort());
    expect(exploreFilterKey(read({ platform: 'Nintendo Switch 2' })))
      .not.toBe(exploreFilterKey(read({ platform: 'Nintendo Switch' })));
  });
  it.each(cases)('parses all exposed sorts and platforms for %s', type => {
    const options = exploreSortOptions(type);
    expect(new Set(options.map(option => option.label)).size).toBe(options.length);
    for (const { value } of options) {
      for (const platform of ['', ...EXPLORE_PLATFORMS]) {
        expect(read({ type, sort: value, platform })).toMatchObject({ type, sort: value, platform });
      }
    }
  });

  it('compares evidenced upcoming windows and leaves TBA last in either direction', () => {
    const day = { precision: 'day', value: '2027-04-20' } as const;
    const quarter = { precision: 'quarter', value: '2027-Q2' } as const;
    const year = { precision: 'year', value: '2027' } as const;
    const unknown = { precision: 'tba' } as const;
    // Exact days lead the wider period that contains them, in both directions.
    const next = { precision: 'day', value: '2027-07-01' } as const;
    expect(compareUpcomingTiming(day, quarter, false)).toBeLessThan(0);
    expect(compareUpcomingTiming(quarter, next, false)).toBeLessThan(0);
    expect(compareUpcomingTiming(quarter, year, false)).toBeLessThan(0);
    expect(compareUpcomingTiming(day, quarter, true)).toBeLessThan(0);
    expect(compareUpcomingTiming(next, quarter, true)).toBeLessThan(0);
    expect(compareUpcomingTiming(year, quarter, true)).toBeGreaterThan(0);
    expect(compareUpcomingTiming(unknown, day, true)).toBeGreaterThan(0);
    expect(compareUpcomingTiming(unknown, day, false)).toBeGreaterThan(0);
  });

  it('accepts every genre, shares the API page cap, and advances the default year', () => {
    for (const genre of Object.keys(EXPLORE_GENRES)) expect(read({ type: 'genre', genre }).genre).toBe(genre);
    expect(read({ page: '251' }).page).toBe(EXPLORE_MAX_PAGE);
    expect(read({ page: '-1' }).page).toBe(1);
    expect(read({ year: '1967' }).year).toBe(1970);
    expect(read({}, 2027).year).toBe(2026);
    expect(exploreFilterKey(read({ sort: 'popular', year: '1990', genre: 'racing' }))).toBe(exploreFilterKey(read({})));
  });
});

describe('Stored artwork and provider links', () => {
  const cover = 'https://images.igdb.com/igdb/image/upload/t_cover_big/co123.jpg';
  const header = 'https://media.rawg.io/media/games/abc/scene.jpg';

  it('keeps the identity-matched poster and separate landscape artwork', () => {
    expect(selectCatalogueArtwork({ cover_image: cover }, header)).toEqual({
      image: cover, imageKind: 'cover', landscapeImage: header, landscapeImageKind: 'artwork',
    });
    expect(selectCatalogueArtwork({ cover_image: cover }).landscapeImageKind).toBe('cover');
    expect(selectCatalogueArtwork(undefined).landscapeImage).toBeNull();
  });

  it('rejects a header with a different stored Steam app ID and links provider-only records by ID', () => {
    const unrelated = 'https://cdn.akamai.steamstatic.com/steam/apps/9/library_hero.jpg';
    expect(selectCatalogueArtwork({ cover_image: cover, header_image: unrelated, steam_app_id: 8 }, header).landscapeImage).toBe(header);
    expect(catalogueGameHref({ slug: 'game', rawgId: 123 })).toBe('/game/game?rawgId=123');
    expect(catalogueGameHref({ slug: 'game', rawgId: 123, catalogueId: 'db-id' })).toBe('/game/game');
  });
});

it('uses the reviewed Steam poster only for the exact non-editorial catalogue edition', () => {
  const header = 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/4084710/header.jpg';
  const game = { id:'009d6bbd-314b-8be3-8ae4-cbe7dff68cf8', slug:'rayman-legends-retold',
    is_featured_manual:false, steam_app_id:4084710, cover_image:header, header_image:header };
  expect(selectCatalogueArtwork(game).image).toContain('library_capsule_2x.jpg');
  for (const patch of [{is_featured_manual:true},{is_featured_manual:undefined},{slug:'other'},{steam_app_id:1}])
    expect(selectCatalogueArtwork({...game,...patch}).image).not.toEqual(expect.stringContaining('library_capsule_2x.jpg'));
});


it('rotates the completed-year chart at UTC midnight while preserving explicit history', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const annual = (year?: string) => parseExploreFilters(key => key === 'type' ? 'popular-in-year' : key === 'year' ? year ?? null : null);
    vi.setSystemTime(new Date('2026-12-31T23:59:59.999Z'));
    const before = annual();
    expect(before).toMatchObject({ year: 2025, sort: 'popular' });
    vi.setSystemTime(new Date('2027-01-01T00:00:00.000Z'));
    expect(annual()).toMatchObject({ year: 2026, sort: 'popular' });
    expect(annual('2025')).toEqual(before);
    expect(annual('2027').year).toBe(2027);
    expect(exploreFilterKey(annual())).not.toBe(exploreFilterKey(before));
  } finally {
    vi.useRealTimers();
  }
});
