import { describe, expect, it } from 'vitest';
import { redactObservabilityEvent } from './VercelObservability';

describe('Vercel observability privacy', () => {
  it.each([
    '/admin/users', '/api/auth/callback', '/auth/confirm', '/library/lists', '/profile/fixture',
    '/reset-password', '/settings',
  ])('excludes %s', (path) => {
    expect(redactObservabilityEvent({ url: `https://www.verdict.games${path}` })).toBeNull();
  });

  it('keeps public route measurements without URL query or fragment values', () => {
    expect(redactObservabilityEvent({
      url: 'https://www.verdict.games/search?q=fixture#section', type: 'pageview',
    })).toEqual({ url: 'https://www.verdict.games/search', type: 'pageview' });
  });
});
