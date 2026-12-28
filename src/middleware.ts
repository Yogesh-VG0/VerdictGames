/**
 * VERDICT.GAMES — Rate Limiting Proxy
 *
 * Per-instance burst limits plus shared atomic limits for writes.
 * Different limits for public reads, authenticated writes, and sensitive endpoints.
 *
 * Managed WAF protections run before application execution.
 *
 * Next 16 proxy.ts only runs in Node. This trial uses the deprecated
 * middleware.ts entry point to measure Edge CPU with the same admission policy.
 */

import { NextRequest, NextResponse } from "next/server";
import { isMutation, isTrustedMutationOrigin, rateLimitBucket } from "@/lib/security/request";
import { consumeMutationLimit, proxyWithdrawal } from '@/lib/security/proxy-checks';
import { cataloguePickerSlug } from '@/lib/catalogue-picker.mjs';
import { catalogueRevision } from '@/lib/catalogue-revision.mjs';
import { catalogueAdmission } from '@/lib/catalogue-admission';
import { previewEdgeGX } from '@/lib/services/preview-edge-gx';

import { WINDOW_SECONDS, checkRateLimit, getConfigForPath } from '@/lib/security/burst';

function getClientIdentifier(request: NextRequest): string {
  // Use X-Forwarded-For (set by Vercel/reverse proxies), fall back to IP
  const forwarded = request.headers.get("x-forwarded-for");
  const ip = forwarded?.split(",")[0]?.trim() ?? "unknown";
  return ip;
}

// ── Proxy ──

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const denial = await proxyWithdrawal(pathname);
  if (denial) return denial;

  if (isMutation(request.method)) {
    if (!isTrustedMutationOrigin(request.headers, request.nextUrl.origin, process.env.NEXT_PUBLIC_SITE_URL)) {
      return NextResponse.json({ error: 'Untrusted request origin' }, { status: 403 });
    }
    const contentType = request.headers.get('content-type')?.split(';')[0].trim();
    if (contentType && !['application/json', 'multipart/form-data'].includes(contentType)) {
      return NextResponse.json({ error: 'Unsupported content type' }, { status: 415 });
    }
  }

  // Back/Forward may restore a document without an RSC request.
  const challenge = request.headers.get('x-verdict-history');
  if (request.method === 'HEAD' && challenge && !/^\/(?:api|_next)(?:\/|$)/.test(pathname)) {
    const headers = {
      'Cache-Control': 'private, no-store', 'CDN-Cache-Control': 'no-store',
      'Vercel-CDN-Cache-Control': 'no-store',
    };
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(challenge)) {
      return new NextResponse(null, { status: 400, headers });
    }
    // After a routing rollback the origin can authorize discarding a
    // package, never revealing it. Compare inherits its game's withdrawal.
    const archived = request.headers.get('x-verdict-pilot-generation');
    let target = pathname;
    if (archived !== null) {
      const { origin, search } = request.nextUrl;
      const picker = cataloguePickerSlug(pathname, search);
      const site = request.headers.get('sec-fetch-site');
      if (origin !== 'https://www.verdict.games' || !/^[a-f0-9]{64}$/.test(archived) ||
          (!picker && (search || !/^\/(?:game|developers)\/[a-z0-9_-]{1,150}$/.test(pathname))) ||
          (site !== null && site !== 'same-origin') ||
          ['authorization', 'range', 'rsc', 'next-action', 'x-deployment-id', 'next-url',
            'next-router-prefetch', 'next-router-state-tree', 'next-router-segment-prefetch',
            'x-http-method-override', 'x-middleware-subrequest', 'x-prerender-revalidate',
            'x-vg-origin'].some(key => request.headers.has(key))) {
        return new NextResponse(null, { status: 503, headers });
      }
      if (picker) {
        target = '/game/' + picker;
        const withdrawn = await proxyWithdrawal(target);
        if (withdrawn) return withdrawn;
      }
    }
    const closed = await catalogueAdmission(target, process.env);
    if (closed) return closed;
    return new NextResponse(null, { status: archived ? 409 : 204, headers: {
      ...(archived && { 'X-Verdict-Reload': archived }),
      ...headers, 'X-Verdict-History': challenge, 'X-Verdict-Revision': catalogueRevision,
    } });
  }

  // HTML, RSC and metadata can be served from cache without reaching a
  // handler. Admission still runs here even though burst limits do not.
  if (!pathname.startsWith("/api/") && pathname !== '/search') {
    return (await catalogueAdmission(pathname, process.env)) ?? NextResponse.next();
  }

  const method = request.method;
  const config = getConfigForPath(pathname, method);
  const clientId = getClientIdentifier(request);

  // Key combines client IP + path prefix bucket (not full path, to avoid per-resource limits)
  const pathBucket = rateLimitBucket(pathname);
  const key = `${clientId}:${pathBucket}:${method}`;

  let { allowed, remaining, resetAt } = checkRateLimit(key, config);

  // Shared atomic limits protect writes across instances.
  // Cached game pages avoid this DB call entirely; managed WAF runs first.
  // Public reads retain the local burst limit and managed WAF protection.
  // Do not write to Postgres before serving a cacheable search response.
  const sharedLimit = isMutation(method);
  if (allowed && sharedLimit &&
      (process.env.VERCEL === '1' || process.env.VERCEL_ENV ||
       (process.env.SUPABASE_SERVICE_ROLE_KEY && process.env.NEXT_PUBLIC_SUPABASE_URL))) {
    try {
      if (!process.env.SUPABASE_SERVICE_ROLE_KEY || !process.env.NEXT_PUBLIC_SUPABASE_URL) {
        throw new Error('Missing shared rate-limit configuration');
      }
      const result = await consumeMutationLimit(
        process.env.NEXT_PUBLIC_SUPABASE_URL,
        process.env.SUPABASE_SERVICE_ROLE_KEY,
        process.env.CRON_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY,
        key, config.limit, WINDOW_SECONDS,
      );
      ({ allowed, remaining, resetAt } = result);
    } catch (error) {
      console.warn('[Rate limit] Shared storage unavailable', {
        type: error instanceof Error ? error.name : 'RPC_ERROR',
      });
      return NextResponse.json({ error: 'Temporarily unavailable. Please retry.' }, { status: 503, headers: { 'Retry-After': '5' } });
    }
  }

  if (!allowed) {
    const retryAfter = Math.ceil((resetAt - Date.now()) / 1000);
    return NextResponse.json(
      { error: "Too many requests. Please try again later." },
      {
        status: 429,
        headers: {
          "Retry-After": String(retryAfter),
          "X-RateLimit-Limit": String(config.limit),
          "X-RateLimit-Remaining": "0",
          "X-RateLimit-Reset": String(Math.ceil(resetAt / 1000)),
        },
      }
    );
  }

  const closed = await catalogueAdmission(pathname, process.env);
  if (closed) return closed;

  if (pathname.startsWith("/api/gx/")) {
    const offloaded = await previewEdgeGX(request, process.env);
    if (offloaded) return offloaded;
  }

  // Add rate limit headers to successful responses
  const response = NextResponse.next();
  response.headers.set("X-RateLimit-Limit", String(config.limit));
  response.headers.set("X-RateLimit-Remaining", String(remaining));
  response.headers.set("X-RateLimit-Reset", String(Math.ceil(resetAt / 1000)));

  return response;
}

// Only static client files are served from the catalogue asset prefix.
// HTML, Flight, packs, sitemaps and dynamic metadata still require admission.
export const config = {
  matcher: ["/((?!_next/static/|vg-catalogue/_next/static/(?:chunks/[a-zA-Z0-9_-]+[.](?:js|css)|media/[a-zA-Z0-9_.-]+[.](?:woff2|png|ico)|[a-f0-9]{40}/_(?:buildManifest|ssgManifest|clientMiddlewareManifest)[.]js)$|_next/image$|favicon[.]ico$|robots[.]txt$|icon-32[.]png$|icon-192[.]png$|icon-512[.]png$|icon-maskable-512[.]png$|VERDICT_LOGO_main[.]png$|og-default[.]png$).*)"],
};
