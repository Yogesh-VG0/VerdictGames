import { expect, test, vi } from 'vitest';
import { renderingCachedHome, withCachedHomeRender } from './homepage-budget';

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
