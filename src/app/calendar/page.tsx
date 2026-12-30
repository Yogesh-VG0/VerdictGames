import Link from "next/link";
import { calendarFacet } from "@/lib/utils/calendar-metadata";
import {releaseRange,loadReleaseWindow} from '@/lib/utils/release-window';
import type { Metadata } from "next";
import { calendarFilters, calendarView, eventSelection } from "@/lib/utils/calendar-filters";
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
  const range = releaseRange(resolvedSearchParams?.range);
  if (range) return {
    title: range === 'week' ? 'Game launches this week' : 'Game launches in the last 30 days',
    robots: {index:false,follow:true}, alternates:{canonical:'/calendar'},
  };
  const canonicalPath = buildCalendarPagePath(state);
  const pageUrl = `${SITE_URL}${canonicalPath}`;
  const { title, description } = getCalendarSeoCopy(state.month);

  return {
    title,
    description,
    robots: calendarFacet(resolvedSearchParams) || state.hadInvalidMonth
      ? {index:false,follow:true} : undefined,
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
  const now = new Date();
  const range = releaseRange(resolvedSearchParams?.range);
  const initialMonthData = range ? await loadReleaseWindow(range,now,month=>loadCalendarMonth(month,200)) : await loadCalendarMonth(state.month).catch(() => ({
    month: state.month, items: [], gxSource: "empty" as const, gxCount: 0, dbCount: 0, unavailable: true,
  }));
  const today = now.toISOString().slice(0, 10);
  const currentMonth = getCalendarMonthKey();

  const params = new URLSearchParams();
  if (range) params.set('range', range);
  for (const key of ['platform','from','event','show']) {
    const value = resolvedSearchParams?.[key];
    if (typeof value === 'string') params.set(key, value);
  }
  const { platform, future } = calendarFilters(params);
  return <><div className="mx-auto max-w-7xl px-5 pt-5 text-right"><Link prefetch={false} href="/events" className="underline">Game showcases</Link></div><CalendarClientPage serverFacet={calendarFacet(resolvedSearchParams) || state.hadInvalidMonth} range={range} initialMonth={range ? currentMonth : state.month} initialPlatform={platform} initialFuture={range==='last30' ? false : future}
    initialSelection={eventSelection(params)} initialView={calendarView(resolvedSearchParams?.status)} initialMonthData={initialMonthData} today={today} currentMonth={currentMonth} /></>;
}
