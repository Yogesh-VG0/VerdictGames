import { afterEach, expect, it, vi } from 'vitest';
import { getAllEditorialReviews, getGlobalReviews, getRawgList, getSteamReviews, searchGames } from './api';

afterEach(() => { vi.unstubAllGlobals(); });

it.each([
  ['genre', (signal: AbortSignal) => getRawgList('genre', {genre:'action'}, signal)],
  ['community', (signal: AbortSignal) => getGlobalReviews({page:2}, signal)],
  ['editorial', (signal: AbortSignal) => getAllEditorialReviews(2, signal)],
  ['steam', (signal: AbortSignal) => getSteamReviews('portal-2', 20, signal)],
  ['suggestions', (signal: AbortSignal) => searchGames({query:'portal'}, signal)],
] as const)('stops the obsolete %s read without returning empty results', async (_, load) => {
  const aborted = vi.fn();
  const send = vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => {
      aborted();
      reject(new DOMException('Cancelled','AbortError'));
    });
  }));
  vi.stubGlobal('fetch',send);
  const controller = new AbortController();
  const result = load(controller.signal);
  controller.abort();
  expect(aborted).toHaveBeenCalledOnce();
  await expect(result).rejects.toThrow();
  expect(send).toHaveBeenCalledOnce();
});
