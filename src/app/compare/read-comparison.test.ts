import { beforeEach, expect, it, vi } from 'vitest';
import { readComparison, readPageComparison } from './read-comparison';

const { query, prepare, withdrawn } = vi.hoisted(() => ({
  query: vi.fn(), prepare: vi.fn(), withdrawn: vi.fn(),
}));
vi.mock('@/lib/catalogue-withdrawal-fallback', () => ({ withdrawnCatalogueFallback: withdrawn }));
vi.mock('@/lib/services/edge-prepared-browse', () => ({
  readPreparedComparison: prepare, applyPublishedIgdb: (row: unknown) => row,
  applyPublishedMetadata: (row: unknown) => row,
}));
vi.mock('@/lib/supabase/public', () => ({
  hasPublicSupabaseEnv: () => true,
  getPublicSupabase: () => ({ from: () => ({
    select: (fields: string) => ({ in: (key: string, ids: string[]) => query(fields, key, ids) }),
  }) }),
}));

const game = {
  id: 'first', slug: 'one', title: 'One', release_status: 'released', release_date: '2020-05-01',
  score: 83, verdict_score: 84, review_count: 54, price_current: 1299, price_currency: 'USD',
  current_players: 0, hltb_main: 8, description: 'Adventure', tags: [], genres: [], platforms: [],
};
const peer = { ...game, id: 'second', slug: 'two', title: 'Two' };
beforeEach(() => {
  vi.resetAllMocks();
  query.mockResolvedValue({ data: [peer, game] });
});

it('uses one narrow page read in requested order and keeps the full API projection', async () => {
  const page = await readPageComparison('one', 'two');
  expect(query).toHaveBeenCalledTimes(1);
  const [fields, key, values] = query.mock.calls[0];
  expect(key).toBe('slug');
  expect(values).toEqual(['one', 'two']);
  expect(fields.split(',')).toEqual(expect.arrayContaining([
    'id', 'slug', 'title', 'description', 'is_adult', 'release_status', 'genres', 'tags',
    'steam_app_id', 'price_deal_url', 'players_updated_at', 'hltb_main', 'verdict_score',
  ]));
  expect(fields).not.toMatch(/\*|screenshots|performance_notes/);
  expect(page?.games.game1.title).toBe('One');
  expect(page?.games.game2.title).toBe('Two');
  await readComparison('one', 'two');
  expect(query).toHaveBeenLastCalledWith('*', 'slug', ['one', 'two']);
});

it('retains the prepared pair identity and full metadata input', async () => {
  prepare.mockResolvedValue({ ids: ['first', 'second'], ratings: [], metadata: [], expiresAt: Date.now() + 60000, certificate: 'verified' });
  expect((await readPageComparison('one', 'two'))?.certificate).toBe('verified');
  expect(query).toHaveBeenCalledWith('*', 'id', ['first', 'second']);
});

it.each([{ is_adult: true }, { release_status: 'withdrawn' }, { release_status: 'delisted' }])(
  'rejects a hidden peer %o', async hidden => {
    query.mockResolvedValue({ data: [game, { ...peer, ...hidden }] });
    expect(await readPageComparison('one', 'two')).toBeNull();
  });

it('does not read withdrawn links and preserves single selections', async () => {
  withdrawn.mockImplementation((path: string) => path === '/game/two');
  expect(await readPageComparison('one', 'two')).toBeNull();
  expect(query).not.toHaveBeenCalled();
  expect((await readPageComparison('one', 'one'))?.games.game2.title).toBe('One');
});
it('discards expired prepared evidence before reading by slug', async () => {
  prepare.mockResolvedValue({ ids: ['first', 'second'], expiresAt: Date.now() - 1 });
  expect((await readPageComparison('one', 'two'))?.certificate).toBeNull();
  expect(query).toHaveBeenLastCalledWith(expect.stringContaining('description'), 'slug', ['one', 'two']);
});

it('only fetches the selected poster and safety fields for a single page selection', async () => {
  const selection = await readPageComparison('one', 'one');
  const [fields, column, values] = query.mock.calls[0];
  expect(column).toBe('slug');
  expect(values).toEqual(['one']);
  expect(fields.split(',')).toEqual(expect.arrayContaining([
    'slug', 'title', 'cover_image', 'description', 'tags', 'genres', 'is_adult',
    'release_status', 'rawg_id', 'steam_app_id', 'igdb_id',
  ]));
  expect(fields).not.toMatch(/\*|price_current|verdict_score|current_players/);
  expect(selection?.games.game2).toBe(selection?.games.game1);
  expect(selection?.games.game1.title).toBe('One');
  await readComparison('one', 'one');
  expect(query).toHaveBeenLastCalledWith('*', 'slug', ['one', 'one']);
});
