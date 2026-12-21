import { describe, expect, it } from 'vitest';
import { withdrawnCatalogueFallback } from './catalogue-withdrawal-fallback';

describe('catalogue fallback before rendering', () => {
  it.each(['/game/malformed%', '/developers/invalid%00name', '/game/segment%2Fpart',
    '/game/segment%252Fpart', '/developers/nested%5Cpart', '/game/malformed%ff',
    '/game/double//segment', '/developers/invalid%23name'])('closes ambiguous paths with no cache grant for %s', path => {
    const response = withdrawnCatalogueFallback(path);
    expect(response?.status).toBe(404);
    for (const name of ['Cache-Control', 'CDN-Cache-Control', 'Vercel-CDN-Cache-Control']) {
      expect(response?.headers.get(name)).toContain('no-store');
    }
  });

  it.each(['/game/valheim', '/game/valheim/', '/game/%76alheim', '/developers/iron-gate-studio',
    '/api/auth/me', '/search', '/game/ordinary-game/reviews'])('leaves other routes to their normal checks for %s', path => {
    expect(withdrawnCatalogueFallback(path)).toBeNull();
  });
});
