import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Game } from '@/lib/types';

const { read } = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('./homepage', () => ({ HOMEPAGE_REVALIDATE_SECONDS: 300, readSharedActivityCandidates: read }));
import { readSharedPlayerObservation } from './public-player-observation';

const game = { id: 'game-id', slug: 'fixture-game', steamAppId: 500, currentPlayers: 1000,
  playersUpdatedAt: '2026-12-01T09:00:00Z' } as Game;
const observed = '2026-12-01T09:50:00Z';
const row = { id: game.id, slug: game.slug, steam_app_id: game.steamAppId,
  current_players: 0, players_updated_at: observed };

beforeEach(() => {
  read.mockReset();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
});

afterEach(() => vi.useRealTimers());

it('copies a newer exact observation including a zero count', async () => {
  read.mockResolvedValue([
    { ...row, current_players: 900, players_updated_at: '2026-12-01T09:40:00Z' },
    row,
  ]);
  expect(await readSharedPlayerObservation(game)).toEqual({ currentPlayers: 0, playersUpdatedAt: observed });
});

it('keeps the detail payload when the snapshot has the wrong identity, invalid evidence or stale data', async () => {
  read.mockResolvedValue([
    { ...row, id: 'different-id' }, { ...row, slug: 'different-slug' }, { ...row, steam_app_id: 900 },
    { ...row, is_adult: true }, { ...row, current_players: -1 },
    { ...row, players_updated_at: '2026-12-01T10:10:00Z' },
    { ...row, players_updated_at: '2026-12-01T01:00:00Z' },
    { ...row, players_updated_at: game.playersUpdatedAt },
  ]);
  expect(await readSharedPlayerObservation(game)).toBeNull();
});

it('avoids shared refreshes for quiet games, previews and already-current activity', async () => {
  expect(await readSharedPlayerObservation({ ...game, currentPlayers: 20 })).toBeNull();
  expect(await readSharedPlayerObservation({ ...game, isPreview: true })).toBeNull();
  expect(await readSharedPlayerObservation({ ...game, playersUpdatedAt: '2026-12-01T09:59:00Z' })).toBeNull();
  expect(read).not.toHaveBeenCalled();
});

it('keeps detail available if the optional snapshot errors or takes more than 650 ms', async () => {
  read.mockRejectedValueOnce(new Error('offline')).mockReturnValueOnce(new Promise(() => {}));
  expect(await readSharedPlayerObservation(game)).toBeNull();
  const pending = readSharedPlayerObservation(game);
  await vi.advanceTimersByTimeAsync(650);
  expect(await pending).toBeNull();
});
