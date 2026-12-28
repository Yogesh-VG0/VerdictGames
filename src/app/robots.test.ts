import { expect, it } from 'vitest';
import robots from './robots';

it('limits bulk discovery and preserves inspection and direct link previews', () => {
  const { rules, sitemap } = robots();
  expect(rules).toEqual([
    { userAgent: '*', disallow: '/' },
    {
      userAgent: [
        'Googlebot', 'Googlebot-Image', 'Googlebot-Video', 'Googlebot-News',
        'SemrushBot', 'SiteAuditBot', 'SemrushBot-BA', 'SemrushBot-SI',
        'SemrushBot-SWA', 'SemrushBot-OCOB', 'SemrushBot-FT', 'SemrushBot-ESI',
      ],
      allow: '/', disallow: [
        '/api/', '/admin/', '/auth/', '/settings', '/library',
        '/search?*q=', '/search?*page=', '/search?*platform=', '/search?*publisher=',
        '/search?*developer=', '/search?*genre=', '/explore?*page=', '/explore?*pageSize=',
        '/explore?*platform=', '/calendar?*month=', '/compare?',
      ],
    },
    {
      userAgent: [
        'Google-InspectionTool', 'Discordbot', 'WhatsApp', 'TelegramBot', 'redditbot',
        'Slackbot', 'Slackbot-LinkExpanding', 'LinkedInBot', 'Twitterbot', 'facebookexternalhit', 'Facebot',
      ],
      allow: '/', disallow: ['/api/', '/admin/', '/auth/', '/settings', '/library'],
    },
    { userAgent: 'Google-Extended', disallow: '/' },
    { userAgent: 'Applebot-Extended', disallow: '/' },
  ]);
  expect(sitemap).toEqual([
    'https://www.verdict.games/sitemap.xml',
    'https://www.verdict.games/sitemap-community.xml',
  ]);
});
