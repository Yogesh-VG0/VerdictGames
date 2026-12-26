import { expect, it } from 'vitest';
import robots from './robots';

it('advertises the signed and public community sitemaps without duplicating the catalogue alias', () => {
  const config = robots();
  expect(config.sitemap).toEqual([
    'https://www.verdict.games/sitemap.xml',
    'https://www.verdict.games/sitemap-community.xml',
  ]);
  expect(Array.isArray(config.rules) && config.rules.slice(0,2)).toEqual(['*', 'Googlebot'].map(userAgent => ({
    userAgent, allow: '/', disallow: ['/api/', '/admin/'],
  })));
});

it('targets search crawlers only for query variants, keeping canonical discovery and retrieval', () => {
  const rules = robots().rules;
  if (!Array.isArray(rules)) throw Error('Missing rules');
  expect(rules[2]).toEqual({
    userAgent:['PerplexityBot','ExaSearchBot'],
    allow:['/','/compare?g1=*&g2='],
    disallow:['/api/','/admin/','/compare?g1=','/search?q=','/search?*&q='],
  });
});
