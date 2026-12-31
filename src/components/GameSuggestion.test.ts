import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { BrowseCard } from '@/lib/ui/homepage-props';
import { exactTitlesFirst, GameSuggestion } from './GameSuggestion';

it('places exact titles first without reordering the shared catalogue response', () => {
  const items = [{ title: 'Dune 2', slug: 'dune-2' }, { title: 'Dune', slug: 'dune' }, { title: 'Dune 3', slug: 'dune-3' }];
  expect(exactTitlesFirst(items, ' DUNE ').map(game => game.slug)).toEqual(['dune', 'dune-2', 'dune-3']);
  expect(items[0].slug).toBe('dune-2');
});

it('shows the studio, supported platforms, year precision and a titled cover fallback', () => {
  const game = {
    title: 'Dune', developer: 'Example studio', platforms: ['PC', 'macOS'],
    releaseTiming: { precision: 'year', value: '2027' }, releaseDate: '2027-12-31',
    coverImage: 'https://images.igdb.com/igdb/image/upload/t_screenshot_big/scene.jpg',
  } as BrowseCard;
  const html = renderToStaticMarkup(createElement(GameSuggestion, { game }));
  for (const text of ['Dune', 'Example studio', 'PC, macOS', '2027', 'poster-placeholder']) expect(html).toContain(text);
  expect(html).not.toContain('12-31');
  expect(html).not.toContain('scene.jpg');
});

it('retains a supported IGDB screenshot as artwork without calling it a portrait',async()=>{
  const {cardBackdrop,isPortraitArtwork}=await import('@/lib/utils/artwork');
  const src='https://images.igdb.com/igdb/image/upload/t_screenshot_big/sckp1x.jpg';
  expect(cardBackdrop(src)).toBe(src);
  expect(isPortraitArtwork(src)).toBe(false);
  expect(cardBackdrop(src.replace('images.igdb.com','untrusted.example'))).toBeNull();
});
