import { afterEach, expect, test, vi } from 'vitest';
import { finishAuthNavigation, openDynamicPage, pilotGeneration } from './catalogue-navigation';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function navigation(markers: string[], sealed = false) {
  const serverTiming = markers.map(description => ({ name: 'verdict-pilot', description }));
  vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ serverTiming } as unknown as PerformanceNavigationTiming]);
  vi.stubGlobal('document', { querySelector: (selector: string) =>
    selector === 'script[src^="/vg-catalogue/_next/static/"]' && sealed ? {} : null });
  const browser = { assign: vi.fn(), reload: vi.fn(), origin: 'https://www.verdict.games' };
  vi.stubGlobal('location', browser);
  return { browser, router: { push: vi.fn(), refresh: vi.fn() } };
}

for (const kind of ['marked', 'missing timing', 'invalid timing']) {
  test('packaged client uses a document across sessions and zones with ' + kind, () => {
    const { router, browser } = navigation(kind === 'marked' ? ['a'.repeat(64)] :
      kind === 'missing timing' ? [] : ['invalid'], kind === 'missing timing');
    openDynamicPage(router, '/search?q=half%20life');
    openDynamicPage(router, '/profile/reader');
    finishAuthNavigation(router, 'recovery');
    expect(browser.assign.mock.calls).toEqual([['/search?q=half%20life'], ['/profile/reader'], ['/reset-password']]);
    expect(browser.reload).not.toHaveBeenCalled();
    for (const action of ['password', 'confirmed', 'logout'] as const) finishAuthNavigation(router, action);
    expect(browser.reload).toHaveBeenCalledTimes(3);
    expect(router.push).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
    if (kind !== 'marked') expect(pilotGeneration()).toBeUndefined();
  });
}

test('regular pages preserve soft navigation and avoid racing recovery with refresh', () => {
  const { router, browser } = navigation([]);
  openDynamicPage(router, '/settings');
  finishAuthNavigation(router, 'password');
  finishAuthNavigation(router, 'logout');
  finishAuthNavigation(router, 'recovery');
  expect(router.push.mock.calls).toEqual([['/settings'], ['/reset-password']]);
  expect(router.refresh).not.toHaveBeenCalled();
  finishAuthNavigation(router, 'confirmed');
  expect(router.refresh).toHaveBeenCalledOnce();
  expect(browser.reload).not.toHaveBeenCalled();
  expect(browser.assign).not.toHaveBeenCalled();
});

test('cross-origin navigation is rejected before either client handles the path', () => {
  const { router, browser } = navigation([]);
  for (const path of ['//example.org', '/\\example.org', 'javascript:void(0)']) {
    expect(() => openDynamicPage(router, path)).toThrow();
  }
  expect(browser.assign).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
});
