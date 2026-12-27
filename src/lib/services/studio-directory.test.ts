import { expect, it } from 'vitest';
import { buildStudioDirectory, studioPage } from './studio-directory';
import { valheimDeveloper } from '@/lib/utils/reviewed-game-metadata.mjs';

const game = { id: 'g', slug: 'game', title: 'Verified game', cover_image: '/cover.webp', developer: 'Studio A' };

it('uses reviewed identities and exact co-developer evidence while preserving independent raw studios', () => {
  const entries = buildStudioDirectory([
    { ...game, id: valheimDeveloper.id, slug: 'valheim', title: 'Valheim', developer: valheimDeveloper.oldName, steam_app_id: 892970 },
    { ...game, id: '4e101686-0892-4775-97f1-5b1608bf5ab7', slug: 'monster-loves-you', title: 'Monster Loves You!', steam_app_id: 226740, developer: 'Radial Games' },
    { ...game, id: 'wrong', slug: 'other-game', steam_app_id: 226740, developer: 'Radial Games' },
  ]);
  expect(entries.map(({ name, count }) => [name, count])).toEqual([
    ['Iron Gate Studio', 1], ['Radial Games', 2], ['Dejobaan Games', 1],
  ]);
});

it('omits unsafe, software, missing-art, unknown and ambiguous matches', () => {
  expect(buildStudioDirectory([
    { ...game, is_adult: true }, { ...game, cover_image: null }, { ...game, developer: 'Unknown' },
    { ...game, title: 'Wallpaper Engine', slug: 'wallpaper-engine', steam_app_id: 431960 },
    { ...game, developer: 'Studio.A' }, { ...game, developer: 'StudioA' },
  ])).toEqual([]);
});

it('preserves the selected company query and order across bounded server pages', () => {
  const studios = buildStudioDirectory(Array.from({ length: 80 }, (_, n) => ({ ...game, developer: 'Game & Studio ' + n })));
  const first = studioPage(studios, { q: ' & studio ', sort: 'name' });
  expect(first.entries).toHaveLength(36);
  expect(first.href(2)).toEqual('/developers?q=%26+studio&sort=name&page=2');
  const second = studioPage(studios, { q: '& Studio', sort: 'name', page: '2' });
  expect(second.entries[0].name).toBe('Game & Studio 36');
  expect(studioPage(studios, { page: '9999' }).entries).toHaveLength(8);
  expect(studioPage(studios, { q: 'unmatched' }).entries).toEqual([]);
  expect(studioPage(studios, { q: ['a', 'b'], page: '-1' }).page).toBe(1);
});
it('retains the reviewed studio spellings and aliases without normalizing unrelated punctuation', () => {
  const names = ['ArenaNet®', 'ArenaNet', '5pb.', '5pb', 'Poppy Works', 'POPPY WORKS.', 'Other', 'Other®', 'Unknown'];
  const rows = names.map((developer, index) => ({ ...game, id: String(index), slug: 'game-' + index, developer }));
  const entries = buildStudioDirectory(rows);
  expect(entries.map(({ slug, name, count }) => [slug, name, count])).toEqual([
    ['arenanet', 'ArenaNet', 2], ['5pb', '5pb.', 2], ['poppy-works', 'Poppy Works', 2],
  ]);
  for (const q of names.slice(0, 6)) {
    expect(studioPage(entries, { q }).total).toBe(1);
    expect(studioPage(buildStudioDirectory(rows.slice().reverse()), { q }).entries[0].name)
      .toBe(studioPage(entries, { q }).entries[0].name);
  }
  expect(buildStudioDirectory([...rows, { ...game, developer: 'Arena.Net' }]).some(row => row.slug === 'arenanet')).toBe(false);
  expect(rows.map(row => row.developer)).toEqual(names);
});

it('does not transfer Terraria to its PC studio when a provider identity conflicts', () => {
  const row = {
    ...game, id: '3c3b1bf3-cb8b-49c2-a2e0-5f8d9aae73c2', slug: 'terraria', title: 'Terraria',
    developer: 'Engine Software', steam_app_id: 105600, rawg_id: 422, igdb_id: 1879,
  };
  expect(buildStudioDirectory([row]).map(x => x.name)).toEqual(['Re-Logic']);
  for (const delta of [{rawg_id: 999}, {igdb_id: 999}, {steam_app_id: 999}, {title: 'Terraria Demo'}]) {
    expect(buildStudioDirectory([{ ...row, ...delta }]).map(x => x.name)).toEqual(['Engine Software']);
  }
});
