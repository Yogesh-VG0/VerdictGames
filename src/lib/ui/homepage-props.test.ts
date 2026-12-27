import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import GameCard from '@/components/GameCard';
import { getHeroReason, getHeroSummary } from '@/lib/utils/homepageHero';
import type { Game } from '@/lib/types';
import { toBrowseCard, toHomepageCard, toSpotlightGame } from './homepage-props';

const game = {
  id: 'fixture', slug: 'fixture', title: 'Fixture', genres: ['Action'], platforms: ['PC'],
  description: 'A detailed description of a game. '.repeat(30), verdictSummary: 'Full verdict',
  releaseDate: '2025-01-02', releaseStatus: 'released', score: 82, confidence: 0.54,
  developer: 'Developer', publisher: 'Publisher', reviewCount: 99, steamReviewCount: 800,
  currentPlayers: 1000, momentum: 0.4, playersUpdatedAt: '2026-12-27T14:00:00Z',
  verdictLabel: 'MUST PLAY', trendingReason: 'Trending Up',
} as Game;

it('sends the final hero copy without unrendered reviews, prices or player snapshots', () => {
  for (const g of [game, { ...game, slug: 'dredge', steamAppId: 1562430 }, { ...game, description: '' }]) {
    const hero = toSpotlightGame(g);
    expect(getHeroSummary(hero)).toEqual(getHeroSummary(g));
    expect(getHeroReason(hero)).toEqual(getHeroReason(g));
    for (const field of ['description','verdictSummary','playersUpdatedAt','currentPlayers','priceCurrent'])
      expect(hero).not.toHaveProperty(field);
    expect(Object.values(hero)).not.toContain(undefined);
  }
});

it('retains display, activity and credit evidence in both search layouts', () => {
  for (const trendingReason of ['Trending Up', 'Popular Now', 'Past Momentum', 'Established', undefined]) {
    const source = { ...game, trendingReason };
    const projected = toBrowseCard(source, true);
    expect(projected).toMatchObject({ developer: 'Developer', publisher: 'Publisher', steamReviewCount: 800 });
    expect(projected).not.toHaveProperty('verdictSummary');
    for (const variant of ['compact', 'default'] as const) {
      const render = (card: ReturnType<typeof toBrowseCard>) =>
        renderToStaticMarkup(createElement(GameCard, { game: card, variant }));
      expect(render(projected)).toBe(render(source));
      expect(render(toBrowseCard(source, false))).toBe(render({ ...source, trendingReason: undefined }));
    }
  }
  const rail = toHomepageCard(Object.freeze(game));
  expect(rail).not.toHaveProperty('playersUpdatedAt');
  expect(rail).not.toHaveProperty('verdictSummary');
  expect(Object.values(rail)).not.toContain(undefined);
});
