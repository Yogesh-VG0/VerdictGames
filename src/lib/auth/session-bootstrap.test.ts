import { afterEach, expect, it, vi } from 'vitest';
import { authStartupNeeded, watchGuestSession } from './session-bootstrap';

afterEach(() => vi.unstubAllGlobals());

it('defers anonymous public routes and detects chunked or verifier cookies', () => {
  const page = new URL('https://fixture.invalid/game/test?sort=popular&type=release#media');
  expect(authStartupNeeded('theme=dark; locale=en', page)).toBe(false);
  expect(authStartupNeeded('other=sb-test-auth-token', page)).toBe(false);
  for (const suffix of ['', '.0', '.12', '-code-verifier']) {
    expect(authStartupNeeded('theme=light; sb-test-auth-token' + suffix + '=fixture', page)).toBe(true);
  }
});

it('starts immediately for account routes and auth callbacks', () => {
  for (const path of ['/library', '/settings', '/admin/editorial', '/reset-password', '/confirm',
    '/auth/callback', '/?code=test', '/?token_hash=test', '/#access_token=test', '/#type=recovery']) {
    expect(authStartupNeeded('', new URL(path, 'https://fixture.invalid'))).toBe(true);
  }
});

it('reads cookies on focus, ignores broadcast data and releases listeners', () => {
  const tab = new EventTarget();
  const doc = Object.assign(new EventTarget(), { cookie: '' });
  const close = vi.fn();
  let send: (data: unknown) => void = () => { throw Error('missing listener'); };
  vi.stubGlobal('window', tab);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('location', new URL('https://fixture.invalid/'));
  vi.stubGlobal('BroadcastChannel', class {
    constructor(name: string) { expect(name).toBe('sb-example-auth-token'); }
    set onmessage(callback: (data: unknown) => void) { send = callback; }
    close = close;
  });
  const start = vi.fn();
  const stop = watchGuestSession('https://example.supabase.co', start);
  expect(start).not.toHaveBeenCalled();
  send({ user: { role: 'admin' } });
  expect(start).toHaveBeenCalledWith();
  doc.cookie = 'sb-example-auth-token.0=fixture';
  tab.dispatchEvent(new Event('focus'));
  expect(start).toHaveBeenCalledTimes(2);
  stop();
  tab.dispatchEvent(new Event('focus'));
  doc.dispatchEvent(new Event('visibilitychange'));
  expect(close).toHaveBeenCalledOnce();
  expect(start).toHaveBeenCalledTimes(2);
});

it('keeps eager initialization when cross-tab notifications are unavailable', () => {
  vi.stubGlobal('BroadcastChannel', undefined);
  const start = vi.fn();
  watchGuestSession('https://fixture.invalid', start)();
  expect(start).toHaveBeenCalledOnce();
});
