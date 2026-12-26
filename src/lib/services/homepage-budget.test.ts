import { expect, test, vi } from 'vitest';
import { boundedHomepageRead, createBudgetedPublicRead, currentHomepageSignal, renderingCachedHome, withCachedHomeRender } from './homepage-budget';

test('only verified page regeneration inherits cold render budgets', async () => {
  vi.stubEnv('VERCEL_ENV', 'preview');
  vi.stubEnv('VERDICT_VERIFIED_HOME', '1');
  vi.stubEnv('VERDICT_HOME_PRERENDER', undefined);
  try {
    const pending = withCachedHomeRender(async () => {
      await Promise.resolve();
      expect(renderingCachedHome()).toBe(true);
      throw new Error('incomplete');
    });
    expect(renderingCachedHome()).toBe(false);
    await expect(pending).rejects.toThrow('incomplete');
    expect(renderingCachedHome()).toBe(false);
    vi.stubEnv('VERDICT_VERIFIED_HOME', '0');
    await withCachedHomeRender(async () => expect(renderingCachedHome()).toBe(false));
  } finally {
    vi.unstubAllEnvs();
  }
});

test('last departure aborts the shared read and late completion cannot replace its successor', async () => {
  const group = createBudgetedPublicRead<string>();
  let finish!: (value: string) => void;
  let signal!: AbortSignal;
  let old!: Promise<string>;
  const first = boundedHomepageRead(30, () => {
    old = group('x', () => {
      signal = currentHomepageSignal()!;
      return new Promise<string>(resolve => { finish = resolve; });
    });
    return old;
  });
  await expect(first).rejects.toMatchObject({ name: 'TimeoutError' });
  expect(signal.aborted).toBe(true);
  let resolveNext!: (value: string) => void;
  const next = group('x', () => new Promise<string>(resolve => { resolveNext = resolve; }));
  finish('stale');
  await expect(old).rejects.toMatchObject({ name: 'TimeoutError' });
  expect(group('x', async () => 'duplicate')).toBe(next);
  resolveNext('new');
  await expect(next).resolves.toBe('new');
  await expect(group('x', async () => 'fresh')).resolves.toBe('fresh');
});

test('a shorter follower deadline cannot cancel the first caller or retain a settled result', async () => {
  const group = createBudgetedPublicRead<number>();
  let finish!: () => void;
  const read = vi.fn(async () => {
    const shared = currentHomepageSignal()!;
    await new Promise<void>(resolve => { finish = resolve; });
    shared.throwIfAborted();
    return 42;
  });
  const first = boundedHomepageRead(1500, () => group('x', read));
  await expect(boundedHomepageRead(30, () => group('x', read))).rejects.toMatchObject({ name: 'TimeoutError' });
  finish();
  await expect(first).resolves.toBe(42);
  expect(read).toHaveBeenCalledOnce();
  expect(currentHomepageSignal()).toBeUndefined();
});

test('failed reads release capacity and independent keys never join', async () => {
  const group = createBudgetedPublicRead<number>(1);
  const failing = group('x', async () => { throw new Error('offline'); });
  const other = group('y', async () => 2);
  await expect(failing).rejects.toThrow('offline');
  await expect(other).resolves.toBe(2);
  await expect(group('x', async () => 3)).resolves.toBe(3);
});
