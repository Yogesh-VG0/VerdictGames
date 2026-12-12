/**
 * GET /api/homepage
 *
 * Initial catalogue aggregator — returns all homepage sections in a single call.
 * Eliminates 5+ separate API calls from the frontend.
 *
 * Returns: { hero, trending, topRated, newReleases, deals, recommendations }
 * hero and trending are distinct pools — hero feeds the carousel,
 * trending feeds the rail. They are pre-deduped server-side.
 * recommendations are genre-diverse picks for anonymous users.
 * deals is a deprecated empty field. Use /api/gx/deals/snapshot.
 */

import { NextResponse } from "next/server";
import {
  homepageApiCacheControl,
  loadHomepageDataWithStatus,
} from "@/lib/services/homepage";
import { jsonError, PRIVATE_RESPONSE_HEADERS } from '@/lib/api/response';
import { startHomepagePhase, withHomepageTimings } from '@/lib/services/homepage-timing';
import { getHomepagePopularityForDisplay } from '@/lib/services/homepage-popularity';

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET() {
  return withHomepageTimings(async (serverTiming) => {
    try {
      const { data, degraded } = await loadHomepageDataWithStatus();
      const now = Date.now();
      const { items: trending, expiresAt } = getHomepagePopularityForDisplay(data.trending, now);
      const publicData = { ...data, trending };
      if (degraded && !Object.values(publicData).some(section => section.length > 0)) {
        const response = jsonError('Game collections are temporarily unavailable. Please retry.', 503);
        response.headers.set('Server-Timing', serverTiming());
        return response;
      }
      const endSerialization = startHomepagePhase('serialization');
      const body = JSON.stringify({ success: true, data: publicData });
      const bytes = Buffer.byteLength(body);
      endSerialization();
      return new NextResponse(body, {
        headers: {
          ...(degraded || data.hero.length ? PRIVATE_RESPONSE_HEADERS : { 'Cache-Control': homepageApiCacheControl(expiresAt, now) }),
          'Content-Type': 'application/json',
          'Server-Timing': [serverTiming(), `response_bytes;desc="${bytes}"`].join(', '),
        },
      });
    } catch (err) {
      console.error("[API] /homepage error:", err);
      return jsonError('Failed to load homepage data.', 503);
    }
  });
}
