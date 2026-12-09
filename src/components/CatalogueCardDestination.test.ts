import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { createElement, type ReactNode } from 'react';
import CatalogueCardDestination from './CatalogueCardDestination';

const auth = vi.hoisted(() => ({ signedIn: false }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: auth.signedIn ? { id: 'member' } : null }) }));

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => createElement('a', { href, 'data-next-link': true }, children),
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
