import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from './route';

const queries = vi.hoisted(() => ({ read: vi.fn(), proof: vi.fn() }));
vi.mock('@/lib/supabase/public', () => ({
  hasPublicSupabaseEnv: () => true,
  getPublicSupabase: () => ({ from: () => ({ select: () => ({ in: queries.read }) }) }),
}));
vi.mock('@/lib/services/edge-prepared-browse', () => ({
  applyPublishedIgdb: (row: unknown) => row,
  applyPublishedMetadata: (row: object, metadata: object | null) => ({ ...row, ...metadata }),
  readPreparedComparison: queries.proof,
  readPublicationProjection: () => null,
  usesIndexedCatalogue: () => true,
}));
vi.mock('@/lib/utils/publicSafety', () => ({ isPublicSafeGame: () => true }));
vi.mock('@/lib/db/mappers', () => ({ mapGameRow: (row: unknown) => row }));

const game1 = { id: 'game-1', slug: 'first', release_status: 'released' };
const game2 = { id: 'game-2', slug: 'second', release_status: 'released' };
const certificate = 'a'.repeat(64);
const request = () => new NextRequest('https://www.verdict.games/api/compare?g1=first&g2=second');

beforeEach(() => {
  queries.read.mockReset().mockResolvedValue({ data: [game1, game2], error: null });
  queries.proof.mockReset();
});

it('reports the certificate only when both exact leased identities were accepted', async () => {
  queries.proof.mockResolvedValue({ ids: [game1.id, game2.id], certificate, expiresAt: Date.now() + 60000,
    ratings: [null, null], metadata: [null, null] });
  const response = await GET(request());
  expect(response.status).toBe(200);
  expect(response.headers.get('x-verdict-projection-certificate')).toBe(certificate);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(queries.read).toHaveBeenCalledExactlyOnceWith('id', [game1.id, game2.id]);
});

it('marks neither admission fallback nor a remapped identity as certified', async () => {
  queries.proof.mockResolvedValueOnce(null).mockResolvedValueOnce({
    ids: [game1.id, 'remapped'], certificate, expiresAt: Date.now() + 60000, ratings: [null, null],
    metadata: [{ coverImage: 'certified portrait' }, null],
  });
  for (let index = 0; index < 2; index++) {
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(response.headers.has('x-verdict-projection-certificate')).toBe(false);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect((await response.json()).data.game1).toEqual(game1);
  }
});

it('renders a single identity through a self-pair and never substitutes a missing game', async () => {
  queries.read.mockResolvedValue({ data: [game1], error: null });
  const single = await GET(new NextRequest('https://www.verdict.games/api/compare?g1=first&g2=first'));
  expect((await single.json()).data).toEqual({ game1, game2: game1 });
  const missing = await GET(request());
  expect(missing.status).toBe(404);
  expect(missing.headers.get('cache-control')).toContain('no-store');
});

it('rejects invalid slugs before reading any rows', async () => {
  const response = await GET(new NextRequest('https://www.verdict.games/api/compare?g1=bad%2Fslug&g2=second'));
  expect(response.status).toBe(400);
  expect(queries.read).not.toHaveBeenCalled();
});

it('distinguishes a failed comparison read from missing identities', async () => {
  queries.read.mockResolvedValue({ data: null, error: new Error('unavailable') });
  const response = await GET(request());
  expect(response.status).toBe(503);
  expect(response.headers.get('cache-control')).toContain('no-store');
});

it('uses the guarded narrow read for the static picker and fails closed on stale selections', async () => {
  const select = () => GET(new NextRequest('https://www.verdict.games/api/compare?g1=first&g2=first&view=page'));
  const single = await select();
  expect(queries.read).toHaveBeenCalledExactlyOnceWith('slug', ['first']);
  expect(single.headers.get('cache-control')).toContain('no-store');
  expect((await single.json()).data).toEqual({ game1, game2: game1 });
  queries.read.mockResolvedValue({ data: [{ ...game1, release_status: 'withdrawn' }], error: null });
  const hidden = await select();
  expect(hidden.status).toBe(404);
  expect(hidden.headers.get('cache-control')).toContain('no-store');
});
