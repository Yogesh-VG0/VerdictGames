import { expect, it } from 'vitest';
import { cleanNews } from './news-feed';

const item = { id: 1, title: 'Pokémon Winds and Waves returns in 2027',
  url: 'https://www.ign.com/pokemon', publisherName: 'IGN.com: Games',
  image: 'https://assets.news.gxcorner.games/file.webp', publisherFavicon: '' };

it('deduplicates across feeds and retains only matching, distinct source coverage', () => {
  const article = { ...item, related: [
    { name: 'GameRant', url: 'https://gamerant.com/pokemon-winds-waves-leak-travel/', icon: '' },
    { name: 'Game Rant', url: 'https://gamerant.com/pokemon-winds-waves/', icon: '' },
    { name: 'IGN', url: 'https://me.ign.com/pokemon-winds-waves', icon: '' },
    { name: 'Feed', url: 'https://www.dualshockers.com/dualshockers-2026-goty-best-shooter-games/', icon: '' },
    { name: 'Outlet', url: 'https://example.org/best-isekai-anime-to-watch-ranked/', icon: '' },
  ] };
  const rows = cleanNews([article, { ...article, id: 2, url: article.url + '?source=other' },
    { ...article, title: 'Different headline', url: article.url + '-new' }]);
  expect(rows).toHaveLength(1);
  expect(rows[0].publisherName).toBe('IGN');
  expect(rows[0].related).toEqual([{ ...article.related[0], name: 'Game Rant' }]);
  expect(cleanNews(rows)).toEqual(rows);
});

it('keeps short English headlines and rejects conflicting language and unsafe links', () => {
  expect(cleanNews([{ ...item, title: 'Hades II review' }])).toHaveLength(1);
  for (const change of [{ url: 'http://example.org/no-https' }, { url: 'https://local.internal/news' },
    { url: 'https://www.ign.com/fr/pokemon' }, { title: 'Das Spiel ist jetzt auf Steam' },
    { title: 'Игровые новости Nintendo' }, { title: 'x'.repeat(401) }, { url: 'https://www.ign.com/' }])
    expect(cleanNews([{ ...item, ...change }])).toEqual([]);
});

it('can show a headline with the local fallback when a thumbnail is missing or untrusted', () => {
  for (const image of ['', 'not an image', 'https://tracker.example/image.png']) {
    expect(cleanNews([{ ...item, image }])[0]).toMatchObject({ title: item.title, image: '' });
  }
});
