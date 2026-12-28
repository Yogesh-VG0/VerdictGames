import { afterEach, describe, expect, it, vi } from 'vitest';
import { editorialReadState, getEditorialReviews, getGameNews, getGameReviews, getSteamReviews, refreshGameDetail } from '@/lib/api';

const initial = {
  id: 'c241eb7d-a5d5-4f7b-bd61-07c9123aea94', slug: 'hades', title: 'Hades', score: 95,
  genres: [], tags: [], platforms: [], screenshots: [], pros: [], cons: [],
};

afterEach(() => vi.unstubAllGlobals());

describe('game detail refresh and optional panels', () => {
  it('distinguishes unavailable, missing and valid game details', async () => {
    const transport = vi.fn()
      .mockResolvedValueOnce(Response.json({ success: false }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ success: false }, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ success: true, data: initial }));
    vi.stubGlobal('fetch', transport);
    await expect(refreshGameDetail(initial)).rejects.toThrow('temporarily unavailable');
    await expect(refreshGameDetail(initial)).resolves.toBeNull();
    await expect(refreshGameDetail(initial)).resolves.toEqual(initial);
    expect(transport).toHaveBeenCalledWith(expect.stringContaining('/api/games/hades'),
      expect.objectContaining({ credentials: 'omit', signal: expect.any(AbortSignal) }));
  });

  it('rejects a different identity or invalid render data without replacing the current document', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ success: true, data: { ...initial, id: 'different-id' } }))
      .mockResolvedValueOnce(Response.json({ success: true, data: { ...initial, screenshots: {} } })));
    await expect(refreshGameDetail(initial)).rejects.toThrow('Invalid game detail response');
    await expect(refreshGameDetail(initial)).rejects.toThrow('Invalid game detail response');
  });

  it('keeps timeouts and malformed optional payloads scoped to their own panel', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockRejectedValueOnce(new DOMException('Timed out', 'TimeoutError'))
      .mockResolvedValueOnce(Response.json({ success: true, data: {} }))
      .mockResolvedValueOnce(Response.json({ success: true, data: { reviews: [null] } }))
      .mockResolvedValueOnce(Response.json({ success: true, data: initial })));
    await expect(getGameNews('hades')).rejects.toThrow();
    await expect(getGameReviews('hades', { publicOnly: true })).rejects.toThrow('Invalid game panel response');
    await expect(getSteamReviews('hades')).rejects.toThrow('Invalid game panel response');
    await expect(refreshGameDetail(initial)).resolves.toEqual(initial);
  });
});

describe('public game panel admission', () => {
  it('waits for the bounded public lookup and trusts only an explicit successful absence', () => {
    const pending = { isLoading: true, isError: false };
    const complete = { isLoading: false, isError: false };
    const data = { noPublishedEditorial: true } as const;
    expect(editorialReadState(pending)).toBe('wait');
    expect(editorialReadState({ ...complete, data })).toBe('absent');
    expect(editorialReadState({ ...complete, data: {} })).toBe('read');
    expect(editorialReadState({ ...complete, data, isError: true })).toBe('read');
    expect(editorialReadState({ ...complete, isError: true })).toBe('read');
  });

  it.each([
    ['https://www.verdict.games', 'omit'],
    ['https://verdict-games-test-verdict-games-team.vercel.app', 'same-origin'],
    ['https://verdict-games-test-verdict-games-team.vercel.app.example.org', 'omit'],
  ])('preserves the public and private request boundary at %s', async (origin, credentials) => {
    vi.stubGlobal('window', {});
    vi.stubGlobal('location', { origin });
    const transport = vi.fn(async () => Response.json({ success: true, data: { items: [], reviews: [] } }));
    vi.stubGlobal('fetch', transport);
    await getGameReviews('hades', { publicOnly: true });
    await getEditorialReviews('hades');
    await getGameReviews('hades');
    expect(transport).toHaveBeenNthCalledWith(1, expect.stringContaining('public=1'),
      expect.objectContaining({ credentials, redirect: 'error' }));
    expect(transport).toHaveBeenNthCalledWith(2, '/api/games/hades/editorial',
      expect.objectContaining({ credentials, redirect: 'error' }));
    expect(transport).toHaveBeenNthCalledWith(3, expect.not.stringContaining('public=1'),
      expect.objectContaining({ credentials: 'include' }));
  });
});
