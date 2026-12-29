import { afterEach, expect, test, vi } from 'vitest';
import { finishAuthNavigation, openDynamicPage, pilotGeneration, replaceAuthPage } from './catalogue-navigation';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function navigation(markers: string[], sealed = false) {
  const serverTiming = markers.map(description => ({ name: 'verdict-pilot', description }));
  vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ serverTiming } as unknown as PerformanceNavigationTiming]);
  vi.stubGlobal('document', { querySelector: (selector: string) =>
    selector === 'script[src^="/vg-catalogue/_next/static/"]' && sealed ? {} : null });
  const browser = { replace: vi.fn(), assign: vi.fn(), reload: vi.fn(), origin: 'https://www.verdict.games' };
  vi.stubGlobal('location', browser);
  return { browser, router: { replace: vi.fn(), push: vi.fn(), refresh: vi.fn() } };
}

for (const kind of ['marked', 'missing timing', 'invalid timing']) {
  test('packaged client uses a document across sessions and zones with ' + kind, () => {
    const { router, browser } = navigation(kind === 'marked' ? ['a'.repeat(64)] :
      kind === 'missing timing' ? [] : ['invalid'], kind === 'missing timing');
    openDynamicPage(router, '/search?q=half%20life');
    openDynamicPage(router, '/profile/reader');
    replaceAuthPage(router, '/reset-password');
    expect(browser.replace).toHaveBeenCalledExactlyOnceWith(browser.origin + '/reset-password');
    expect(router.replace).not.toHaveBeenCalled();
    expect(browser.assign.mock.calls).toEqual([['/search?q=half%20life'], ['/profile/reader']]);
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
  replaceAuthPage(router, '/reset-password');
  expect(router.replace).toHaveBeenCalledExactlyOnceWith('/reset-password');
  expect(router.push.mock.calls).toEqual([['/settings']]);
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

test.each([[], ['a'.repeat(64)]])('callback uses one document request and preserves encoded parameters %s', (...markers) => {
  const { router, browser } = navigation(markers);
  const path = '/api/auth/callback?code=fixture%2Bcode&next=%2Fgame%2Fportal-2';
  replaceAuthPage(router, path);
  expect(browser.replace).toHaveBeenCalledExactlyOnceWith(browser.origin + path);
  expect(router.replace).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
  expect(router.refresh).not.toHaveBeenCalled();
});

test('rejects unrelated and external auth targets', () => {
  const { router, browser } = navigation([]);
  for (const path of ['//example.org/reset-password', '/explore', 'javascript:void(0)']) {
    expect(() => replaceAuthPage(router, path)).toThrow();
  }
  expect(browser.replace).not.toHaveBeenCalled();
  expect(router.replace).not.toHaveBeenCalled();
});
