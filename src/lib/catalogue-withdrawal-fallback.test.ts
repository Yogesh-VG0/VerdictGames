import { describe, expect, it } from 'vitest';
import { catalogueIdentityPath, withdrawnCatalogueFallback } from './catalogue-withdrawal-fallback';

describe('catalogue fallback before rendering', () => {
  it.each(['/game/malformed%', '/developers/invalid%00name', '/game/segment%2Fpart',
    '/game/segment%252Fpart', '/developers/nested%5Cpart', '/game/malformed%ff',
    '/game/double//segment', '/api/games/game%252Freviews', '/api/developers/bad%00slug',
    '/api/games/bad%2fslug/related', '/developers/invalid%23name'])('closes ambiguous paths with no cache grant for %s', path => {
    const response = withdrawnCatalogueFallback(path);
    expect(response?.status).toBe(404);
    for (const name of ['Cache-Control', 'CDN-Cache-Control', 'Vercel-CDN-Cache-Control']) {
      expect(response?.headers.get(name)).toContain('no-store');
    }
  });

  it.each(['/game/valheim', '/game/valheim/', '/game/%76alheim', '/developers/iron-gate-studio',
    '/api/games/valheim/related', '/api/developers/iron-gate-studio', '/api/games/top-rated',
    '/api/auth/me', '/search', '/game/ordinary-game/reviews'])('leaves other routes to their normal checks for %s', path => {
    expect(withdrawnCatalogueFallback(path)).toBeNull();
  });
});

describe('public identity across cached representations', () => {
  it.each(['', '/reviews', '/achievements', '/deals', '/editorial', '/news', '/related',
    '/steam-reviews', '/system-requirements'])('maps game API suffix "%s" to its page', suffix => {
    expect(catalogueIdentityPath('/api/games/%76Alheim' + suffix + '/')).toBe('/game/valheim');
  });

  it('shares developer identity without matching administrative or account routes', () => {
    expect(catalogueIdentityPath('/api/developers/Iron-Gate-Studio')).toBe('/developers/iron-gate-studio');
    for (const path of ['/api/admin/games/id/delete', '/api/auth/me', '/api/library', '/api/ingest/game']) {
      expect(catalogueIdentityPath(path)).toBeNull();
    }
  });
});
