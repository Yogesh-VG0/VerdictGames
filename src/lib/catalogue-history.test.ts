import { afterEach, expect, test, vi } from 'vitest';
import { guardCatalogueHistory } from './catalogue-history';
import { catalogueRevision } from './catalogue-revision.mjs';

const a = 'a'.repeat(64);
const b = 'b'.repeat(64);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function restore(markers: string[], approved: string | null) {
  const dialog = {
    open: false, setAttribute() {}, addEventListener() {}, append() {}, remove() {},
    showModal() { this.open = true; }, close() { this.open = false; },
  };
  const button = {hidden: false, focus: vi.fn()};
  vi.stubGlobal('window', Object.assign(new EventTarget(), {setTimeout, clearTimeout}));
  vi.stubGlobal('document', {
    createElement: (tag: string) => tag === 'dialog' ? dialog : tag === 'button' ? button : {setAttribute() {}},
    body: {append() {}},
  });
  vi.stubGlobal('location', {origin: 'https://pilot.invalid', pathname: '/game/example'});
  const serverTiming = markers.map(description => ({name: 'verdict-pilot', description}));
  vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{serverTiming} as unknown as PerformanceNavigationTiming]);
  const requests: Headers[] = [];
  vi.stubGlobal('fetch', async (_url: string, options: RequestInit) => {
    const headers = new Headers(options.headers);
    requests.push(headers);
    return new Response(null, {status: 204, headers: {
      'cache-control': 'private, no-store',
      'x-verdict-history': headers.get('x-verdict-history')!,
      'x-verdict-revision': catalogueRevision,
      ...(approved && {'x-verdict-pilot-generation': approved}),
    }});
  });
  const cleanup = guardCatalogueHistory();
  // Changing the current timing data must never retarget the saved document.
  serverTiming.splice(0, serverTiming.length, {name:'verdict-pilot', description:b});
  window.dispatchEvent(new Event('popstate'));
  return {dialog, button, requests, cleanup};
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
