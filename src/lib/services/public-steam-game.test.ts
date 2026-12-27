import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadPublicSteamGame } from './public-steam-game';

const fixture = vi.hoisted(() => ({
  gate: null as Promise<void> | null, reads: 0,
  row: {
    id: 'game-id', steam_app_id: 123, title: 'Fixture Game', cover_image: null,
    header_image: null, steam_total_count: 12, is_adult: false,
    tags: ['Nudity'], genres: ['Adventure'], description: null,
  },
}));

vi.mock('@/lib/supabase/public', () => ({
  hasPublicSupabaseEnv: () => true,
  getPublicSupabase: () => {
    let signal: AbortSignal;
    const query = {
      select: () => query, eq: () => query, abortSignal: (value: AbortSignal) => { signal = value; return query; },
      maybeSingle: async () => {
        fixture.reads++;
        if (fixture.gate) await fixture.gate;
        signal.throwIfAborted();
        return { data: fixture.row, error: null };
      },
    };
    return { from: () => query };
  },
}));

describe('public Steam supplements', () => {
  beforeEach(() => {
    fixture.reads = 0;
    fixture.gate = null;
    fixture.row = { ...fixture.row, title: 'Fixture Game', steam_app_id: 123, is_adult: false };
  });

  it('finishes the shared Steam lookup for another panel when the first one times out', async () => {
    const { boundedHomepageRead } = await import('./homepage-budget');
    let release!: () => void;
    fixture.gate = new Promise<void>(resolve => { release = resolve; });
    const first = boundedHomepageRead(30, () => loadPublicSteamGame('fixture'));
    const other = loadPublicSteamGame('fixture');
    try {
      await expect(first).rejects.toMatchObject({ name: 'TimeoutError' });
    } finally {
      release();
    }
    await expect(other).resolves.toMatchObject({ steam_app_id: 123 });
    expect(fixture.reads).toBe(1);
  });

  it('preserves Steam data for a mainstream game with ordinary warnings', async () => {
    await expect(loadPublicSteamGame('fixture')).resolves.toMatchObject({ steam_app_id: 123 });
  });

  it.each([
    ['metro-exodus-enhanced-edition', 412020],
    ['nierautomata-game-of-the-yorha-edition', 524220],
    ['destiny-2-shadowkeep', 1085660],
  ])('does not serve base app supplements for %s', async (slug, appId) => {
    fixture.row = { ...fixture.row, steam_app_id: appId };
    await expect(loadPublicSteamGame(slug)).resolves.toMatchObject({ steam_app_id: null });
  });

  it('keeps reviewed spelling aliases separate from the source owner', async () => {
    fixture.row = { ...fixture.row, id: '772c8c70-a53a-4cd3-ad83-ed4f16323069', steam_app_id: 1875830 };
    await expect(loadPublicSteamGame('shin-megami-tensei-v-vengeance-digital-deluxe-edition'))
      .resolves.toMatchObject({ steam_app_id: null });
    fixture.row = { ...fixture.row, id: 'other' };
    await expect(loadPublicSteamGame('shin-megami-tensei-v-vengeance'))
      .resolves.toMatchObject({ steam_app_id: 1875830 });
  });

  it('rejects withdrawn source rows and reviewed adult-only identities before returning Steam data', async () => {
    fixture.row = { ...fixture.row, is_adult: true };
    await expect(loadPublicSteamGame('withdrawn')).resolves.toBeNull();
    fixture.row = { ...fixture.row, is_adult: false, title: "Cat's Kiss" };
    await expect(loadPublicSteamGame('cats-kiss')).resolves.toBeNull();
  });
});
