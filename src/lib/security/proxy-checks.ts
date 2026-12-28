import { catalogueIdentityPath, deniedCatalogueResponse, isWithdrawn } from '../catalogue-identity.mjs';
import type { Database } from '../supabase/types';

const encoder = new TextEncoder();
const hex = (value: ArrayBuffer) =>
  Array.from(new Uint8Array(value), byte => byte.toString(16).padStart(2, '0')).join('');

export async function proxyWithdrawal(pathname: string) {
  const path = catalogueIdentityPath(pathname);
  if (path === null) return null;
  if (path === false) return deniedCatalogueResponse();
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(path));
  return isWithdrawn(hex(digest)) ? deniedCatalogueResponse() : null;
}

// Same single atomic PostgREST operation and bucket as the application client.
// Never forward caller headers or retry a possibly committed increment.
export async function consumeMutationLimit(
  base: string, serviceKey: string, secret: string, key: string,
  limit: number, windowSeconds: number, send = fetch,
) {
  const url = new URL(base);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
      (url.protocol !== 'https:' &&
        !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new Error('Invalid rate-limit origin');
  }
  const signer = await crypto.subtle.importKey(
    'raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const bucket = hex(await crypto.subtle.sign('HMAC', signer, encoder.encode(key)));
  const params: Database['public']['Functions']['consume_api_rate_limit']['Args'] = {
    p_bucket: bucket, p_limit: limit, p_window: windowSeconds,
  };
  // Modern Supabase secret keys are opaque. Only legacy service JWTs
  // belong in Authorization as well as the project API key header.
  const headers = new Headers({ 'Content-Type': 'application/json', apikey: serviceKey });
  if (!serviceKey.startsWith('sb_')) headers.set('Authorization', 'Bearer ' + serviceKey);
  const response = await send(new URL('/rest/v1/rpc/consume_api_rate_limit', url), {
    method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error',
    headers,
    body: JSON.stringify(params), signal: AbortSignal.timeout(5000),
  });
  if (response.status !== 200) throw new Error('Rate-limit storage unavailable');
  const rows = await response.json();
  const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
  if (typeof row?.allowed !== 'boolean' || !Number.isInteger(row.remaining) ||
      row.remaining < 0 || row.remaining >= limit || (!row.allowed && row.remaining !== 0) ||
      typeof row.reset_at !== 'string' || !Number.isFinite(Date.parse(row.reset_at))) {
    throw new Error('Invalid rate-limit result');
  }
  return { allowed: row.allowed as boolean, remaining: row.remaining as number, resetAt: Date.parse(row.reset_at) };
}
