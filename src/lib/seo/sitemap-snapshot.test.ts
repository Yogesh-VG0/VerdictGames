import { describe, expect, it } from 'vitest';
import { isCompleteSitemapSnapshot, sitemapRowPaths } from './sitemap-snapshot.mjs';

describe('published sitemap eligibility', () => {
  const game = {
    slug: 'valid-game', title: 'Mature adventure', developer: 'Studio & Friends', has_art: true,
    tags: ['Mature', 'Nudity'], genres: ['Adventure'],
  };

  it('keeps safe detail pages and derives developer links using the existing slug rules', () => {
    expect(sitemapRowPaths('games', game)).toEqual(['/game/valid-game', '/developers/studio-and-friends']);
    expect(sitemapRowPaths('games', { ...game, has_art: false })).toEqual(['/game/valid-game']);
  });

  it('omits reviewed desktop software and its derived developer link', () => {
    expect(sitemapRowPaths('games', { ...game, title: 'Wallpaper Engine', slug: 'wallpaper-engine' })).toEqual([]);
  });

  it('excludes known aliases, unsafe descriptions and unsafe tags', () => {
    expect(sitemapRowPaths('games', { ...game, slug: 'black-myth-wu-kong' })).toEqual([]);
    expect(sitemapRowPaths('games', { ...game, unsafe_description: true })).toEqual([]);
    expect(sitemapRowPaths('games', { ...game, tags: ['Adult Content'] })).toEqual([]);
  });

  it('refuses incomplete, empty, duplicate, off-site or private entries', () => {
    const snapshot = { version: 2, sitemapRevision: '1', withdrawalRevision: '0', complete: true, count: 2, paths: ['/game/valid-game', '/lists/curated'] };
    expect(isCompleteSitemapSnapshot(snapshot)).toBe(true);
    for (const sample of [
      { ...snapshot, complete: false }, { ...snapshot, count: 0, paths: [] },
      { ...snapshot, paths: ['/game/valid-game', '/game/valid-game'] },
      { ...snapshot, paths: ['/game/valid-game', '/library/secret'] },
      { ...snapshot, paths: ['/game/valid-game', '//elsewhere.test'] },
    ]) expect(isCompleteSitemapSnapshot(sample)).toBe(false);
  });
});

it('keeps persisted sitemap members within the two-path limit for co-developed games', () => {
  const game = { id:'4e101686-0892-4775-97f1-5b1608bf5ab7', slug:'monster-loves-you',
    title:'Monster Loves You!', steam_app_id:226740, developer:'Radial Games', has_art:true };
  expect(sitemapRowPaths('games', game)).toEqual(['/game/monster-loves-you','/developers/radial-games']);
  expect(sitemapRowPaths('games', {...game, steam_app_id:1})).toEqual(['/game/monster-loves-you','/developers/radial-games']);
  expect(sitemapRowPaths('games', {...game, has_art:false})).toEqual(['/game/monster-loves-you']);
  expect(sitemapRowPaths('games', {...game, unsafe_description:true})).toEqual([]);
});
