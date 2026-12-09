import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { createElement, type ReactNode } from 'react';
import CatalogueCardDestination from './CatalogueCardDestination';

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => createElement('a', { href, 'data-next-link': true }, children),
}));

describe('Catalogue card navigation', () => {
  it('opens a canonical game as a same-tab document', () => {
    const html = renderToStaticMarkup(createElement(CatalogueCardDestination, { href: '/game/rogue-trooper-redux', children: 'Read Verdict' }));
    expect(html).toBe('<a href="/game/rogue-trooper-redux">Read Verdict</a>');
  });

  it('preserves provider preview links, other Next routes and external destinations', () => {
    for (const href of ['/game/provider-preview?rawgId=153', '/developers/iron-gate-studio']) {
      expect(renderToStaticMarkup(createElement(CatalogueCardDestination, { href, children: 'Details' }))).toContain('data-next-link');
    }
    const external = renderToStaticMarkup(createElement(CatalogueCardDestination, { href: 'https://www.nintendo.com/us/', children: 'Official page' }));
    expect(external).toContain('target="_blank"');
    expect(external).toContain('rel="noopener noreferrer"');
  });
});
