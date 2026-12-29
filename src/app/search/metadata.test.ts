import { expect, it, vi } from 'vitest';
import { generateMetadata } from './page';

vi.mock('@/components/CatalogueResults', () => ({ default: () => null }));
vi.mock('@/components/DeferredResults', () => ({ default: () => null }));
vi.mock('@/lib/services/search', () => ({ SEARCH_REVALIDATE_SECONDS: 300 }));

it.each<[Record<string, string | string[]>, string, boolean]>([
  [{}, '/search', true],
  [{ sort: 'newest' }, '/search?sort=newest', true],
  [{ sort: ['newest', 'upcoming'] }, '/search?sort=newest', false],
  [{ sort: 'newest', extra: 'value' }, '/search?sort=newest', false],
  [{ sort: 'relevance' }, '/search', false],
  [{ page: '1' }, '/search', false],
  [{ sort: 'unknown' }, '/search', false],
  [{ q: 'portal' }, '/search?q=portal', false],
  [{ sort: 'newest', page: '2' }, '/search?sort=newest&page=2', false],
])('limits Browse indexing to canonical requests %j', async (params, canonical, index) => {
  const meta = await generateMetadata({ searchParams: Promise.resolve(params) });
  expect(meta.alternates?.canonical).toBe(canonical);
  expect(meta.robots).toEqual({ index, follow: true });
});
