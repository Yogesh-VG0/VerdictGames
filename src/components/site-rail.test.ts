import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { themeBootstrap } from '@/lib/theme-preference';

const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');

function boot(saved: string | null, touch: boolean) {
  const classes = new Set<string>();
  vi.stubGlobal('document', { documentElement: { classList: {
    toggle: (name: string, on: boolean) => on ? classes.add(name) : classes.delete(name),
  } } });
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'vg-rail' ? saved : null });
  vi.stubGlobal('window', { matchMedia: (query: string) => ({ matches: query.includes('hover: none') && touch }) });
  new Function(themeBootstrap)();
  return classes.has('rail-pinned');
}
afterEach(() => vi.unstubAllGlobals());

it('starts compact with a mouse, open on touch, and honours a saved choice', () => {
  expect(boot(null, false)).toBe(false);
  expect(boot(null, true)).toBe(true);
  expect(boot('full', false)).toBe(true);
  expect(boot('small', true)).toBe(false);
});

it('opens over the page after a pause, and can be dismissed', () => {
  expect(css).toMatch(/\.site-rail:hover:not\(\[data-dismissed\]\) \{ width:232px;[^}]*transition-delay:150ms/);
  expect(css).toMatch(/\.site-rail:has\(:focus-visible\):not\(\[data-dismissed\]\) \{ width:232px/);
  // It slides in both directions. A zero duration makes it jump.
  expect(css).toMatch(/\.site-rail \{ transition:width 200ms var\(--vg-ease-out\) 200ms/);
  // Only pinning changes the page width.
  expect(css.match(/--rail-width:232px/g)).toHaveLength(1);
});

it('never leaves an animation running on headings', () => {
  const rule = css.match(/animation: verdict-heading [^;]+;/)?.[0];
  expect(rule).toBeTruthy();
  expect(rule).not.toContain('infinite');
});
