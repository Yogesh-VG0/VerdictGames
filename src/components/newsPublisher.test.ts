import { expect, it } from 'vitest';
import { newsPublisher } from './newsPublisher';

it('names known outlets from their own domain and keeps other feed names', () => {
  expect(newsPublisher('Latest Articles Feed', 'https://www.dualshockers.com/a/')).toBe('DualShockers');
  expect(newsPublisher('Ign: news', 'https://www.ign.com/articles/a')).toBe('IGN');
  expect(newsPublisher('Ign: news', 'https://me.ign.com/en/a')).toBe('IGN');
  expect(newsPublisher('Polygon', 'https://www.polygon.com/a')).toBe('Polygon');
  expect(newsPublisher('Other', 'https://notign.com/a')).toBe('Other');
  expect(newsPublisher('Feed', 'not a url')).toBe('Feed');
});
