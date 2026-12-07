import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadPublicSteamGame } from './public-steam-game';

const fixture = vi.hoisted(() => ({
  row: {
    id: 'game-id', steam_app_id: 123, title: 'Fixture Game', cover_image: null,
    header_image: null, steam_total_count: 12, is_adult: false,
    tags: ['Nudity'], genres: ['Adventure'], description: null,
  },
}));

vi.mock('@/lib/supabase/public', () => ({
  hasPublicSupabaseEnv: () => true,
  getPublicSupabase: () => {
    const query = {
      select: () => query, eq: () => query, abortSignal: () => query,
      maybeSingle: async () => ({ data: fixture.row, error: null }),
    };
    return { from: () => query };
  },
}));

describe('public Steam supplements', () => {
  beforeEach(() => {
    fixture.row = { ...fixture.row, title: 'Fixture Game', is_adult: false };
  });

  it('preserves Steam data for a mainstream game with ordinary warnings', async () => {
    await expect(loadPublicSteamGame('fixture')).resolves.toMatchObject({ steam_app_id: 123 });
  });

  it('rejects withdrawn source rows and reviewed adult-only identities before returning Steam data', async () => {
    fixture.row = { ...fixture.row, is_adult: true };
    await expect(loadPublicSteamGame('withdrawn')).resolves.toBeNull();
    fixture.row = { ...fixture.row, is_adult: false, title: "Cat's Kiss" };
    await expect(loadPublicSteamGame('cats-kiss')).resolves.toBeNull();
  });
});
