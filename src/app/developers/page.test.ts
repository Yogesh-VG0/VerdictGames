import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';

const directory = vi.hoisted(() => vi.fn());
vi.mock('@/lib/services/public-discovery', () => ({ publicStudioDirectory: directory }));
import { GET } from './directory/unavailable/route';
import DevelopersPage, { generateMetadata } from './page';

afterEach(() => { vi.unstubAllEnvs(); directory.mockReset(); });

it('renders verified studio links, filters server-side and keeps facets out of search indexes', async () => {
  vi.stubEnv('NEXT_PUBLIC_VERDICT_CHARTS', '1');
  const props = { searchParams: Promise.resolve({ q: 'Valve' }) };
  directory.mockResolvedValue([
    { slug: 'valve-software', name: 'Valve Software', count: 3, sample: 'Counter-Strike 2' },
    { slug: 'other', name: 'Other', count: 2, sample: 'Other game' },
  ]);
  const html = renderToStaticMarkup(await DevelopersPage(props));
  expect(html).toContain('href="/developers/valve-software"');
  expect(html).toContain('Counter-Strike 2');
  expect(html).not.toContain('href="/developers/other"');
  expect((await generateMetadata(props)).robots).toEqual({ index: false, follow: true });
  expect(directory).toHaveBeenCalledTimes(1);
});

it('redirects a missing snapshot to a retryable unavailable response', async () => {
  vi.stubEnv('NEXT_PUBLIC_VERDICT_CHARTS', '1');
  directory.mockRejectedValue(new Error('Missing admission'));
  await expect(DevelopersPage({ searchParams: Promise.resolve({}) })).rejects.toThrow('NEXT_REDIRECT');
  const unavailable = GET();
  expect(unavailable.status).toBe(503);
  expect(unavailable.headers.get('retry-after')).toBe('60');
  expect(unavailable.headers.get('cache-control')).toBe('no-store');
  expect(await unavailable.text()).toContain('href="/developers"');
});
