import { expect, it } from 'vitest';
import robots from './robots';

it('advertises the signed and public community sitemaps without duplicating the catalogue alias', () => {
  const config = robots();
  expect(config.sitemap).toEqual([
    'https://www.verdict.games/sitemap.xml',
    'https://www.verdict.games/sitemap-community.xml',
  ]);
  expect(config.rules).toEqual(['*', 'Googlebot'].map(userAgent => ({
    userAgent, allow: '/', disallow: ['/api/', '/admin/'],
  })));
});
