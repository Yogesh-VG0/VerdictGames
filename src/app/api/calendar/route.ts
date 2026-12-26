/**
 * GET /api/calendar — Release calendar
 *
 * Query params: month (YYYY-MM), limit
 */

export const revalidate = 300; // ISR: revalidate every 5 minutes

import { NextRequest, NextResponse } from "next/server";
import { jsonBadRequest, jsonError } from "@/lib/api/response";
import { CALENDAR_DEFAULT_LIMIT, loadCalendarMonth, normalizeCalendarLimit, calendarApiCacheControl, CALENDAR_REVALIDATE_SECONDS } from "@/lib/services/calendar";
import { parseCalendarPageState } from "@/lib/utils/gx-calendar";

if (CALENDAR_REVALIDATE_SECONDS !== revalidate) {
  throw new Error("Calendar API route revalidate must match the shared calendar loader contract.");
}

export async function GET(request: NextRequest) {
  const requestedAt = Date.now();
  const state = parseCalendarPageState(request.nextUrl.searchParams);
  const rawLimit = Number.parseInt(request.nextUrl.searchParams.get("limit") ?? String(CALENDAR_DEFAULT_LIMIT), 10);
  const limit = normalizeCalendarLimit(rawLimit);

  if (state.hadInvalidMonth) {
    return jsonBadRequest("Invalid month format. Expected YYYY-MM.");
  }

  try {
    const data = await loadCalendarMonth(state.month, limit);
    if (data.unavailable && data.items.length === 0) {
      return jsonError("Release calendar is temporarily unavailable", 503);
    }

    return NextResponse.json(
      { success: true, data },
      {
        status: 200,
        headers: {
          "Cache-Control": data.unavailable ? "no-store" : calendarApiCacheControl(requestedAt),
        },
      }
    );
  } catch (err) {
    console.error("[API] /calendar error:", err);
    return jsonError("Release calendar is temporarily unavailable", 503);
  }
}
