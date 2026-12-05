import { afterEach, describe, expect, it, vi } from 'vitest';
import { getGameNews, getGameReviews, getSteamReviews, refreshGameDetail } from '@/lib/api';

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
