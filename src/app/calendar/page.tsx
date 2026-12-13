import type { Metadata } from "next";
import { calendarFilters } from "@/lib/utils/calendar-filters";
import CalendarClientPage from "@/components/CalendarClientPage";
import { loadCalendarMonth, CALENDAR_REVALIDATE_SECONDS } from "@/lib/services/calendar";
import { buildCalendarPagePath, getCalendarMonthKey, getCalendarSeoCopy, parseCalendarPageState } from "@/lib/utils/gx-calendar";
import { buildSocialMetadata, SITE_URL } from "@/lib/seo";

if (!CALENDAR_REVALIDATE_SECONDS) {
  throw new Error("Calendar page requires the shared calendar loader revalidate contract.");
}

interface CalendarPageProps {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

export async function generateMetadata({ searchParams }: CalendarPageProps): Promise<Metadata> {
  const resolvedSearchParams = searchParams ? await searchParams : undefined;
  const state = parseCalendarPageState(resolvedSearchParams);
  const canonicalPath = buildCalendarPagePath(state);
  const pageUrl = `${SITE_URL}${canonicalPath}`;
  const { title, description } = getCalendarSeoCopy(state.month);

  return {
    title,
    description,
    keywords: ["game release calendar", "upcoming games", "game launch dates", "new game releases"],
    alternates: { canonical: canonicalPath },
    ...buildSocialMetadata({
      title,
      description,
      url: pageUrl,
    }),
  };
}

export default async function CalendarPage({ searchParams }: CalendarPageProps) {
  const resolvedSearchParams = searchParams ? await searchParams : undefined;
  const state = parseCalendarPageState(resolvedSearchParams);
  const initialMonthData = await loadCalendarMonth(state.month).catch(() => ({
    month: state.month, items: [], gxSource: "empty" as const, gxCount: 0, dbCount: 0, unavailable: true,
  }));
  const today = new Date().toISOString().slice(0, 10);
  const currentMonth = getCalendarMonthKey();

  const params = new URLSearchParams();
  for (const key of ['platform','from']) {
    const value = resolvedSearchParams?.[key];
    if (typeof value === 'string') params.set(key, value);
  }
  const { platform, future } = calendarFilters(params);
  return <CalendarClientPage initialMonth={state.month} initialPlatform={platform} initialFuture={future}
    initialMonthData={initialMonthData} today={today} currentMonth={currentMonth} />;
}
