import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { createElement, type ReactNode } from 'react';
import GameCard from './GameCard';
import CatalogueCardDestination from './CatalogueCardDestination';

const auth = vi.hoisted(() => ({ signedIn: false }));
vi.mock('@/hooks/useAuth', () => ({ useAuthUser: () => auth.signedIn ? { id: 'member' } : null }));

vi.mock('next/link', () => ({
  default: ({ href, children, 'aria-label': label }: { href: string; children: ReactNode; 'aria-label'?: string }) =>
    createElement('a', { href, 'data-next-link': true, 'aria-label': label }, children),
}));

const render = (href: string, caption: string) => renderToStaticMarkup(CatalogueCardDestination({ href, children: caption }));

describe('Catalogue card navigation', () => {
  it('opens a canonical game as a same-tab document', () => {
    const html = render('/game/rogue-trooper-redux', 'Read Verdict');
    expect(html).toBe('<a href="/game/rogue-trooper-redux">Read Verdict</a>');
  });

  it('preserves provider preview links, other Next routes and external destinations', () => {
    for (const href of ['/game/provider-preview?rawgId=153', '/developers/iron-gate-studio']) {
      expect(render(href, 'Details')).toContain('data-next-link');
    }
    const external = render('https://www.nintendo.com/us/', 'Official page');
    expect(external).toContain('target="_blank"');
    expect(external).toContain('rel="noopener noreferrer"');
  });

  it('uses the incumbent client navigation when the session is signed in', () => {
    auth.signedIn = true;
    try {
      expect(render('/game/hades-ii', 'Read Verdict')).toContain('data-next-link');
    } finally {
      auth.signedIn = false;
    }
  });
});

describe('Game card link names', () => {
  const game = {
    id: 'game', title: 'Example & Co', slug: 'example', coverImage: '', genres: [],
    platforms: [], score: 82, verdictLabel: 'WORTH IT' as const, releaseDate: '2025-10-22',
  };
  it.each(['default', 'compact', 'spotlight', 'studio'] as const)('names the single %s link without relying on article text', variant => {
    for (const signedIn of [false, true]) {
      auth.signedIn = signedIn;
      try {
        const html = renderToStaticMarkup(createElement(GameCard, {game, variant}));
        expect(html.match(/<a /g)).toHaveLength(1);
        expect(html).toContain(variant === 'compact'
          ? 'aria-label="Example &amp; Co, Review count unavailable, 2025, Verdict 82 out of 100"'
          : 'aria-label="Example &amp; Co, 2025, Verdict 82 out of 100"');
      } finally {
        auth.signedIn = false;
      }
    }
  });

  it('distinguishes a release with no confirmed date from a scored result', () => {
    const html = renderToStaticMarkup(createElement(GameCard, {
      game: {...game, isProvisional: true, releaseDateTba: true}, variant: 'compact', position: 4,
    }));
    expect(html).toContain('aria-label="Example &amp; Co, Result 4, Date TBA"');
  });

  it('keeps full counts, confidence and supported platforms available to list readers', () => {
    const html = renderToStaticMarkup(createElement(GameCard, {
      game: {...game, platforms: ['PC'], reviewCount: 10008127, confidence: 0.8}, variant: 'compact',
    }));
    expect(html).toContain('Example &amp; Co, PC, 10,008,127 scoring reviews, 80% confidence, 2025, Verdict 82 out of 100');
  });

  it('keeps unverified previews separate from rated games in both layouts', () => {
    for (const variant of ['default', 'compact'] as const) {
      const html = renderToStaticMarkup(createElement(GameCard, {
        game: {...game, isPreview: true, reviewCount: 120, confidence: 0.6}, variant,
      }));
      expect(html).toContain('>Preview</span>');
      expect(html).not.toMatch(/scoring reviews|60% confidence|Verdict 82/);
    }
  });

  it('keeps the new-tab warning for an explicitly named official page', () => {
    const html = renderToStaticMarkup(CatalogueCardDestination({
      href: 'https://www.nintendo.com/', label: 'Example', children: 'Example',
    }));
    expect(html).toContain('aria-label="Example. Open official page in a new tab"');
  });
});
