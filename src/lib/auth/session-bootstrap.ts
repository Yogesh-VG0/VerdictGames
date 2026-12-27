// Signals only decide when to load the SDK. They never establish identity.
export function authStartupNeeded(cookie: string, url: URL): boolean {
  const fragment = new URLSearchParams(url.hash.slice(1));
  return /(?:^|;\s*)sb-[^=;]+-auth-token(?:[.-][^=;]*)?=/.test(cookie)
    || /^\/(?:auth|confirm|reset-password|settings|library|admin)(?:\/|$)/.test(url.pathname)
    || [url.searchParams, fragment].some(params => params.get('type') === 'recovery')
    || ['code', 'token_hash', 'error_description', 'access_token', 'refresh_token']
      .some(key => url.searchParams.has(key) || fragment.has(key));
}

// The default Supabase storage key also names its cross-tab channel.
// Register before checking cookies so a concurrent sign-in isn't lost.
export function watchGuestSession(endpoint: string, start: () => void) {
  const check = () => {
    try {
      if (authStartupNeeded(document.cookie, new URL(location.href))) start();
    } catch {
      start();
    }
  };
  let channel: BroadcastChannel;
  try {
    channel = new BroadcastChannel('sb-' + new URL(endpoint).hostname.split('.')[0] + '-auth-token');
  } catch {
    start();
    return () => {};
  }
  // Ignore broadcast contents entirely. Re-read through Supabase.
  channel.onmessage = () => start();
  window.addEventListener('focus', check);
  window.addEventListener('pageshow', check);
  document.addEventListener('visibilitychange', check);
  window.cookieStore?.addEventListener('change', check);
  check();
  return () => {
    channel.close();
    window.removeEventListener('focus', check);
    window.removeEventListener('pageshow', check);
    document.removeEventListener('visibilitychange', check);
    window.cookieStore?.removeEventListener('change', check);
  };
}
