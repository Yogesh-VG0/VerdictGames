import { expect, it } from 'vitest';
import { steamPanelApp, matchingSteamPanel } from './steam-panel';

it('only requests provider panels for a usable listing on the current edition', () => {
  const game = { slug: 'edenwound', id: 'fixture', steamAppId: 3890260 };
  expect(steamPanelApp(game)).toBe(3890260);
  expect(steamPanelApp({ ...game, isPreview: true })).toBeNull();
  for (const steamAppId of [undefined, 0, -1, 0.5, Infinity])
    expect(steamPanelApp({ ...game, steamAppId })).toBeNull();
  expect(steamPanelApp({ ...game, slug: 'counter-strike-global-offensive', steamAppId: 730 })).toBeNull();
  expect(steamPanelApp({ slug: 'shin-megami-tensei-v-vengeance-digital-deluxe-edition',
    id: '772c8c70-a53a-4cd3-ad83-ed4f16323069', steamAppId: 1875830 })).toBeNull();
});

it('keeps genuine empty responses and rejects mismatched observations', () => {
  const data = { steamAppId: 620, reviews: [] };
  expect(matchingSteamPanel(620, data)).toBe(data);
  for (const steamAppId of [undefined, null, 730]) {
    expect(() => matchingSteamPanel(620, { steamAppId })).toThrow('listing changed');
  }
});
