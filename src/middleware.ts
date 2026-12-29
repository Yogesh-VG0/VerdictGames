/**
 * VERDICT.GAMES — Rate Limiting Proxy
 *
 * Per-instance burst limits plus shared atomic limits for writes.
 * Different limits for public reads, authenticated writes, and sensitive endpoints.
 *
 * Managed WAF protections run before application execution.
 *
 */

import { NextRequest, NextResponse } from "next/server";
import { isMutation, isTrustedMutationOrigin, rateLimitBucket } from "@/lib/security/request";
import { consumeMutationLimit, proxyWithdrawal } from '@/lib/security/proxy-checks';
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

export const config = { matcher: ["/api/:path*"] };
