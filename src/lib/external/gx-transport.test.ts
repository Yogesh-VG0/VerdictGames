import { afterEach, expect, it, vi } from 'vitest';
import { createGXTransport } from './gx-transport';

const feed = 'https://api.news.gxcorner.games/news';
const popular = feed + '/popular';
const games = 'https://proxy.gxcorner.games/desktop';
const body = { news: [{ title: 'Story' }] };
const ok = (headers?: HeadersInit) => Response.json(body, { headers });

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('coalesces reads, isolates validators and honors no-store', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(ok({ etag: '"feed-v1"' }))
    .mockResolvedValueOnce(Response.json([{ title: 'Other' }]))
    .mockResolvedValueOnce(new Response(null, { status: 304 }))
    .mockResolvedValueOnce(ok({ etag: '"private"', 'cache-control': 'no-store' }))
    .mockResolvedValueOnce(ok());
  vi.stubGlobal('fetch', fetch);
  const read = createGXTransport();
  expect(await Promise.all([read(feed, 0), read(feed, 0)])).toEqual([body, body]);
  expect(fetch).toHaveBeenCalledTimes(1);
  await read(popular);
  expect(await read(feed, 0)).toEqual(body);
  await read(feed, 0); await read(feed, 0);
  expect(fetch.mock.calls[1][1].headers).toEqual({});
  expect(fetch.mock.calls[2][1]).toMatchObject({
    headers: { 'If-None-Match': '"feed-v1"' }, credentials: 'omit', redirect: 'error', cache: 'no-store',
  });
  expect(fetch.mock.calls[4][1].headers).toEqual({});
});

it('honors Retry-After across one origin without automatic retries', async () => {
  vi.useFakeTimers();
  const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '125' } }))
    .mockResolvedValueOnce(Response.json({ data: { sectionType: [{ games: [{}] }] } }))
    .mockResolvedValueOnce(ok());
  vi.stubGlobal('fetch', fetch);
  const read = createGXTransport();
  await expect(read(feed)).rejects.toThrow('429');
  await read(games);
  vi.advanceTimersByTime(124_999);
  await expect(read(popular)).rejects.toThrow('deferred');
  expect(fetch).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(1);
  await expect(read(feed)).resolves.toEqual(body);
});

it('uses Last-Modified for conditional requests and honors HTTP-date deferrals', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-26T10:00:00Z'));
  const modified = new Date(Date.now() - 300_000).toUTCString();
  const fetch = vi.fn().mockResolvedValueOnce(ok({ 'last-modified': modified }))
    .mockResolvedValueOnce(new Response(null, { status: 503,
      headers: { 'retry-after': new Date(Date.now() + 90_000).toUTCString() } }))
    .mockResolvedValueOnce(new Response(null, { status: 304 }));
  vi.stubGlobal('fetch', fetch);
  const read = createGXTransport();
  await read(feed, 0);
  await expect(read(feed, 0)).rejects.toThrow('503');
  vi.advanceTimersByTime(89_999);
  await expect(read(feed, 0)).rejects.toThrow('deferred');
  vi.advanceTimersByTime(1);
  expect(await read(feed, 0)).toEqual(body);
  expect(fetch.mock.calls[2][1].headers).toEqual({ 'If-Modified-Since': modified });
});

it('keeps distinct feed, popular, games and highlights envelopes', async () => {
  const highlights = 'https://proxy.gxcorner.games/desktop/highlights/us/en';
  const fetch = vi.fn().mockResolvedValueOnce(Response.json([{}])).mockResolvedValueOnce(ok())
    .mockResolvedValueOnce(Response.json({ data: { sectionType: [{ highlights: [{}] }] } }))
    .mockResolvedValueOnce(Response.json({ data: { sectionType: [{ games: [{}] }] } }));
  vi.stubGlobal('fetch', fetch);
  const read = createGXTransport();
  for (const url of [feed, popular, games, highlights]) await expect(read(url)).rejects.toThrow('Unusable');
});

it('backs off exponentially and resets after a success', async () => {
  vi.useFakeTimers();
  const fetch = vi.fn().mockRejectedValueOnce(Error('offline'))
    .mockResolvedValueOnce(Response.json({ news: [] })).mockResolvedValueOnce(ok())
    .mockResolvedValueOnce(new Response(null, { status: 503 })).mockResolvedValueOnce(ok());
  vi.stubGlobal('fetch', fetch);
  const read = createGXTransport();
  for (const delay of [30_000, 60_000, 30_000]) {
    await expect(read(feed)).rejects.toThrow();
    vi.advanceTimersByTime(delay - 1);
    await expect(read(feed)).rejects.toThrow('deferred');
    vi.advanceTimersByTime(1);
    if (delay === 60_000) await read(feed);
  }
  expect(await read(feed)).toEqual(body);
  expect(fetch).toHaveBeenCalledTimes(5);
});

it('rejects unexpected hosts, unbacked 304s, oversized and malformed feeds', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 304 }))
    .mockResolvedValueOnce(ok({ 'content-length': '8000000' })).mockResolvedValueOnce(Response.json([null]));
  vi.stubGlobal('fetch', fetch);
  await expect(createGXTransport()('https://news.invalid')).rejects.toThrow('origin');
  for (let index = 0; index < 3; index++) await expect(createGXTransport()(feed)).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(3);
});
