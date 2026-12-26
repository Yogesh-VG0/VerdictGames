import { expect, it } from 'vitest';
import { newsHref, newsPage, NEWS_PAGE_SIZE } from './news-page';

const stories = Array.from({length: 53}, (_, id) => ({
  id, title: 'Game ' + id, url: 'https://publisher.test/' + id,
  publisherName: id % 2 ? 'Console & PC' : 'Studio News',
  image: 'https://publisher.test/image' + id, publisherFavicon: '',
}));

it('bounds the initial image set and keeps every story reachable exactly once', () => {
  const first = newsPage(stories, '');
  expect(first.items).toHaveLength(NEWS_PAGE_SIZE);
  expect(first.pages).toBe(5);
  const all = Array.from({length:first.pages}, (_, i) => newsPage(stories, '?page=' + (i+1)).items);
  expect(all.flat()).toEqual(stories);
  expect(newsPage(stories, '?page=99').items).toEqual(stories.slice(48));
});

it('paginates the selected publisher in the feed order and restores it from history', () => {
  const href = newsHref('Console & PC', 2);
  expect(href).toBe('/news?source=Console+%26+PC&page=2');
  const page = newsPage(stories, new URL(href, 'https://example.test').search);
  expect(page).toMatchObject({ page: 2, pages: 3, selected: 'Console & PC', total: 26 });
  expect(page.items).toEqual(stories.filter(item => item.id % 2).slice(12,24));
  expect(newsHref(page.selected, 1)).toBe('/news?source=Console+%26+PC');
  expect(newsHref('All', 1)).toBe('/news');
});

it('recovers from stale source links and invalid page numbers', () => {
  expect(newsPage(stories, '?source=Gone&page=1.5')).toMatchObject({ selected: 'All', page: 1, total: 53 });
  expect(newsPage([], '?source=Gone&page=22')).toMatchObject({ selected: 'All', page: 1, pages: 0, items: [] });
  expect(newsPage([{...stories[0],url:'https://uk.ign.com/entry'}], '?source=IGN').selected).toBe('IGN');
});
