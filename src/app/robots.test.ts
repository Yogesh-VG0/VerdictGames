import { expect, it } from 'vitest';
import robots from './robots';

it('defaults to denial and permits only Google indexing and Semrush on public pages', () => {
  const { rules, sitemap } = robots();
  expect(rules).toEqual([
    { userAgent: '*', disallow: '/' },
    {
      userAgent: [
        'Googlebot', 'Googlebot-Image', 'Googlebot-Video', 'Googlebot-News',
        'SemrushBot', 'SiteAuditBot', 'SemrushBot-BA', 'SemrushBot-SI',
        'SemrushBot-SWA', 'SemrushBot-OCOB', 'SemrushBot-FT', 'SemrushBot-ESI',
      ],
      allow: '/', disallow: ['/api/', '/admin/'],
    },
    { userAgent: 'Google-Extended', disallow: '/' },
  ]);
  expect(sitemap).toEqual([
    'https://www.verdict.games/sitemap.xml',
    'https://www.verdict.games/sitemap-community.xml',
  ]);
});
