import { strict as assert } from 'node:assert';

// Keep the health credential out of browser processes and redirects.
const credential = process.env.VERDICT_HEALTH_KEY;
delete process.env.VERDICT_HEALTH_KEY;

export function healthHeaders(input, method, headers, key = credential) {
  const url = new URL(input);
  assert(url.origin === 'https://www.verdict.games' && !url.username && !url.password);
  assert(method === 'GET' || method === 'HEAD');
  if (!key) return headers;
  assert(/^[a-f0-9]{64}$/.test(key));
  return { ...headers, 'x-verdict-health': key };
}

export function healthFetch(url, init = {}) {
  return fetch(url, { ...init, redirect: 'manual',
    headers: healthHeaders(url, init.method ?? 'GET', init.headers) });
}

export async function healthRoute(route) {
  if (!credential) return route.continue();
  const req = route.request();
  const headers = healthHeaders(req.url(), req.method(), req.headers());
  try {
    const response = await route.fetch({ headers, maxRedirects: 0, timeout: 10000 });
    await route.fulfill({ response });
  } catch {
    await route.abort();
  }
}
