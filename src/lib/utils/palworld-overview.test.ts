import { expect, it } from 'vitest';
import { sanitizeDiscoveryDescription } from './discovery';
import { reviewedGameMetadata } from './reviewed-game-metadata.mjs';

const row = {
  id: '267525e0-fe5c-44bf-91c4-c43e4f65ac51', slug: 'palworld', title: 'Palworld',
  steam_app_id: 1623730, rawg_id: 718135, igdb_id: 151665,
  release_date: '2024-01-19', release_status: null,
  description: 'Palworld is an upcoming action-adventure, survival, and monster-taming game created and published by Japanese developer Pocketpair.',
  igdb_summary: null, wikipedia_excerpt: null,
};

it('retains the reviewed release and renders a current overview for the old preview', () => {
  expect(sanitizeDiscoveryDescription(row, '2026-12-20')).toContain('creatures called Pals');
  expect(reviewedGameMetadata(row).release_date).toBe('2026-07-09');
});

it('preserves later descriptions and does not transfer copy to another listing', () => {
  for (const change of [{ id: 'other' }, { slug: 'palworld-edition' }, { steam_app_id: 1 },
    { description: 'New editorial copy.' }]) {
    expect(reviewedGameMetadata({ ...row, ...change }).description).toBeUndefined();
  }
});
