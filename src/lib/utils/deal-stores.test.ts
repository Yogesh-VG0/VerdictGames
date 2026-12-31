import { expect, test } from 'vitest';
import { dealStores, dealsForStore } from './deal-stores';
import { popularGenres } from '@/components/GenreChoices';

test('Browse Deals lists distinct stores, and selecting one keeps only its deals', () => {
  const deals = [
    { storeName: 'Steam', genres: ['Action', 'RPG'] },
    { storeName: 'Epic', genres: ['RPG'] },
    { storeName: 'Steam', genres: ['RPG'] },
    { storeName: '', genres: ['Action'] },
  ];
  expect(dealStores(deals)).toEqual(['Epic', 'Steam']);
  expect(dealsForStore(deals, 'Steam')).toEqual([deals[0], deals[2]]);
  expect(dealsForStore(deals, 'All')).toEqual(deals);
  expect(popularGenres(deals)).toEqual(['RPG', 'Action']);
});
