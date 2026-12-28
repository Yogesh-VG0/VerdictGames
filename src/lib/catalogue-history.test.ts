import { afterEach, expect, test, vi } from 'vitest';
import { runInNewContext } from 'node:vm';
import { catalogueBootstrap } from './catalogue-bootstrap';
import { guardCatalogueHistory } from './catalogue-history';
import { catalogueRevision } from './catalogue-revision.mjs';

const a = 'a'.repeat(64);
const b = 'b'.repeat(64);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function restore(markers: string[], approved: string | null, pathname = '/game/example', search = '', early: Event[] = [], origin = "https://pilot.invalid", sealed = false, reload?: string) {
  const dialog = {
    open: false, setAttribute() {}, addEventListener() {}, append() {}, remove() {},
    showModal() { this.open = true; }, close() { this.open = false; },
  };
  const button = {hidden: false, focus: vi.fn()};
  vi.stubGlobal('window', Object.assign(new EventTarget(), {setTimeout, clearTimeout}));
  vi.stubGlobal('document', {
    querySelector: () => sealed ? {} : null,
    documentElement: {hidden: false},
    createElement: (tag: string) => tag === 'dialog' ? dialog : tag === 'button' ? button : {setAttribute() {}},
    body: {append() {}},
  });
  vi.stubGlobal('location', {origin, pathname, search, reload: vi.fn()});
  const serverTiming = markers.map(description => ({name: 'verdict-pilot', description}));
  vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{serverTiming} as unknown as PerformanceNavigationTiming]);
  const requests: Headers[] = [];
  const targets: string[] = [];
  const optionsSeen: RequestInit[] = [];
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    targets.push(url);
    optionsSeen.push(options);
    const headers = new Headers(options.headers);
    requests.push(headers);
    return new Response(null, {status: reload ? 409 : 204, headers: {
      ...(reload && {'x-verdict-reload': reload}),
      'cache-control': 'private, no-store',
      'x-verdict-history': headers.get('x-verdict-history')!,
      'x-verdict-revision': catalogueRevision,
      ...(approved && {'x-verdict-pilot-generation': approved}),
    }});
  });
  runInNewContext(catalogueBootstrap, { window, document });
  for (const event of early) window.dispatchEvent(event);
  const coveredBeforeHydration = document.documentElement.hidden;
  const cleanup = guardCatalogueHistory();
  // Changing the current timing data must never retarget the saved document.
  serverTiming.splice(0, serverTiming.length, {name:'verdict-pilot', description:b});
  if (!early.length) window.dispatchEvent(new Event('popstate'));
  return {dialog, button, requests, targets, optionsSeen, cleanup, coveredBeforeHydration};
}

test.each([
  {original: a, approved: a, reveal: true},
  {original: a, approved: b, reveal: false},
  {original: a, approved: null, reveal: false},
  {original: null, approved: b, reveal: false},
  {original: null, approved: null, reveal: true},
])('restoring a document requires its original generation ($original → $approved)', async ({original,approved,reveal}) => {
  const {dialog, button, requests, cleanup} = restore(original ? [original] : [], approved);
  try {
    expect(dialog.open).toBe(true);
    await Promise.resolve();
    expect(requests).toHaveLength(1);
    expect(requests[0].get('x-verdict-pilot-generation')).toBe(original);
    expect(dialog.open).toBe(!reveal);
    expect(button.hidden).toBe(reveal);
  } finally {
    cleanup();
  }
});

test('malformed or repeated pilot markers stay covered without a request', () => {
  for (const markers of [['broken'], [a,b]]) {
    const {dialog, button, requests, cleanup} = restore(markers, a);
    expect(requests).toHaveLength(0);
    expect(dialog.open).toBe(true);
    expect(button.hidden).toBe(false);
    cleanup();
  }
});

test.each([
  {markers: [a], path: '/compare', search: '?g1=portal-2', target: '/compare?g1=portal-2'},
  {markers: [], path: '/compare', search: '?g1=portal-2', target: '/compare'},
  {markers: [a], path: '/game/portal-2', search: '?token=private', target: '/game/portal-2'},
])('uses only the approved history identity $target', async ({markers, path, search, target}) => {
  const {dialog, targets, cleanup} = restore(markers, markers[0] ?? null, path, search);
  try {
    await Promise.resolve();
    expect(targets).toEqual(['https://pilot.invalid' + target]);
    expect(dialog.open).toBe(false);
  } finally { cleanup(); }
});

test.each(['', '?g1=a&g1=b', '?g1=a&g2=b', '?g1=a&token=private', '?g1=%61', '?g1=' + 'x'.repeat(101)])(
  'keeps an ambiguous packaged selection covered without forwarding %s', search => {
    const {dialog, targets, cleanup} = restore([a], a, '/compare', search);
    try {
      expect(targets).toEqual([]);
      expect(dialog.open).toBe(true);
    } finally { cleanup(); }
  },
);

test('does not reveal a new selection when an earlier history verification completes', async () => {
  const {dialog, button, cleanup} = restore([a], a, '/compare', '?g1=first');
  try {
    location.search = '?g1=second';
    await Promise.resolve();
    expect(dialog.open).toBe(true);
    expect(button.hidden).toBe(false);
  } finally { cleanup(); }
});

test.each([a, b, null])('early Compare traversal waits for live approval %s', async approved => {
  const events = [new Event('popstate'), Object.assign(new Event('pageshow'), { persisted: true })];
  const state = restore([a], approved, '/compare', '?g1=portal-2', events);
  try {
    expect(state.coveredBeforeHydration).toBe(true);
    expect(document.documentElement.hidden).toBe(false);
    expect(state.dialog.open).toBe(true);
    expect(state.targets).toEqual(['https://pilot.invalid/compare?g1=portal-2']);
    expect(window.__vgHistoryReady).toBeUndefined();
    await Promise.resolve();
    expect(state.dialog.open).toBe(approved !== a);
    expect(state.button.hidden).toBe(approved === a);
  } finally { state.cleanup(); }
});

test('ordinary initial pageshow never creates an extra visibility request', () => {
  const state = restore([], null, '/game/example', '', [Object.assign(new Event('pageshow'), { persisted: false })]);
  try {
    expect(state.coveredBeforeHydration).toBe(false);
    expect(state.targets).toEqual([]);
    expect(state.dialog.open).toBe(false);
    window.dispatchEvent(new Event('popstate'));
    expect(state.requests).toHaveLength(1);
    expect(document.documentElement.hidden).toBe(false);
  } finally { state.cleanup(); }
});

const preview = 'https://verdict-games-8r16j0a2x-verdict-games-team.vercel.app';
test.each([
  {origin: 'https://www.verdict.games', marker: a, credentials: 'same-origin'},
  {origin: 'https://www.verdict.games.example.org', marker: a, credentials: 'omit'},
  {origin: preview, marker: null, credentials: 'same-origin'},
  {origin: preview, marker: a, credentials: 'omit'},
  {origin: preview + '.example.org', marker: null, credentials: 'omit'},
  {origin: 'https://www.verdict.games', marker: null, credentials: 'omit'},
])('history credentials on $origin with $marker', async ({origin, marker, credentials}) => {
  const { dialog, optionsSeen, cleanup } = restore(marker ? [marker] : [], marker, '/', '', [], origin);
  try {
    await Promise.resolve();
    expect(optionsSeen).toMatchObject([{ method: 'HEAD', cache: 'no-store', redirect: 'error', credentials }]);
    expect(dialog.open).toBe(false);
  } finally {
    cleanup();
  }
});

test('an archived page without Server-Timing cannot fall back to ordinary history admission', () => {
  const state = restore([], null, '/game/example', '', [], 'https://www.verdict.games', true);
  try {
    expect(state.requests).toHaveLength(0);
    expect(state.dialog.open).toBe(true);
    expect(state.button.hidden).toBe(false);
  } finally {
    state.cleanup();
  }
});

test.each([a, b])('a verified reload keeps the old page covered during rollover (%s)', async reload => {
  const state = restore([a], null, '/game/example', '', [], 'https://www.verdict.games', false, reload);
  try {
    await Promise.resolve();
    expect(state.dialog.open).toBe(true);
    expect(location.reload).toHaveBeenCalledTimes(reload === a ? 1 : 0);
    expect(state.button.hidden).toBe(reload === a);
  } finally {
    state.cleanup();
  }
});
