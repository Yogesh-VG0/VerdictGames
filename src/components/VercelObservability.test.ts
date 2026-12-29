import { describe, expect, it } from 'vitest';
import { redactObservabilityEvent } from './VercelObservability';

describe('Vercel observability privacy', () => {
  it.each([
    '/admin/users', '/api/auth/callback', '/auth/confirm', '/library/lists', '/profile/fixture',
    '/reset-password', '/settings',
  ])('excludes %s', (path) => {
    expect(redactObservabilityEvent({ url: `https://www.verdict.games${path}` })).toBeNull();
  });

  it.each([
    'https://www.verdict.games/unknown/fixture',
    'https://www.verdict.games/%70rofile/fixture',
    'https://www.verdict.games/game/a/b',
    'https://preview.example/search',
    'https://fixture@www.verdict.games/game/a',
    'http://www.verdict.games/',
  ])('drops noncanonical or unrecognized event URLs (%s)', url => {
    expect(redactObservabilityEvent({url})).toBeNull();
  });

  it.each(['/', '/calendar', '/explore', '/game/portal-2', '/developers/wooden-crow', '/lists/games_2026'])(
    'allows public measurements at %s', path => {
      const clean = 'https://www.verdict.games' + path;
      expect(redactObservabilityEvent({url:clean+'?q=fixture#panel'})).toEqual({url:clean});
    },
  );

  it('keeps public route measurements without URL query or fragment values', () => {
    expect(redactObservabilityEvent({
      url: 'https://www.verdict.games/search?q=fixture#section', type: 'pageview',
    })).toEqual({ url: 'https://www.verdict.games/search', type: 'pageview' });
  });
});
