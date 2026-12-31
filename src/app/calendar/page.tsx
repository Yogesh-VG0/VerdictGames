import { Showcases } from '@/app/events/Showcases';
import { calendarEvents } from '@/lib/services/calendar-events';
import Link from "next/link";
import { calendarFacet } from "@/lib/utils/calendar-metadata";
import {getServerSupabase} from '@/lib/supabase/server';
import {withdrawnCatalogueFallback} from '@/lib/catalogue-withdrawal-fallback';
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
  if(resolvedSearchParams?.view==='events')return {title:'Game showcases',alternates:{canonical:'/calendar?view=events'}};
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
  const eventsOnly=resolvedSearchParams?.view==='events';
  const tabs=<nav aria-label="Calendar views" className="mx-auto flex max-w-7xl gap-3 px-5 pt-5">
    {['Releases','Events'].map((label,i)=><Link key={label} prefetch={false} href={i?'/calendar?view=events':'/calendar'}
      aria-current={eventsOnly===!!i?'page':undefined}
      className="inline-flex min-h-11 items-center rounded-xl border border-border px-4 font-semibold aria-[current=page]:bg-accent/15 aria-[current=page]:text-accent">{label}</Link>)}
  </nav>;
  const events=calendarEvents();
  if(eventsOnly)return <>{tabs}<div className="mx-auto max-w-7xl px-5 py-6"><h1 className="text-3xl font-bold">Game showcases</h1>
    <Showcases items={await events} now={now.getTime()} /><p className="text-sm text-secondary">Showcases from IGDB and GX Corner</p></div></>;
  const initialMonthData = range ? await loadReleaseWindow(range,now,month=>loadCalendarMonth(month,200)) : await loadCalendarMonth(state.month).catch(() => ({
    month: state.month, items: [], gxSource: "empty" as const, gxCount: 0, dbCount: 0, unavailable: true,
  }));
  let weekly: Array<{slug:string;day:string;name:string;platforms:string[];cover:string;interest:number}> = [];
  if (range === 'week' && !initialMonthData.items.length && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    const {data} = await getServerSupabase().from('gx_cache').select('payload,fetched_at')
      .eq('feed_key','discovery:calendar:week:v1').abortSignal(AbortSignal.timeout(1500)).maybeSingle();
    if (data && Array.isArray(data.payload) && Date.parse(data.fetched_at) <= now.getTime())
      weekly = (data.payload as unknown as typeof weekly).filter(row => /^[a-z0-9-]+$/.test(row.slug) &&
        !withdrawnCatalogueFallback('/game/'+row.slug) && /^[a-z0-9]+$/i.test(row.cover));
  }
  const today = now.toISOString().slice(0, 10);
  const currentMonth = getCalendarMonthKey();

  const params = new URLSearchParams();
  if (range) params.set('range', range);
  for (const key of ['platform','from','event','show']) {
    const value = resolvedSearchParams?.[key];
    if (typeof value === 'string') params.set(key, value);
  }
  const { platform, future } = calendarFilters(params);
  return <>{tabs}<CalendarClientPage showcases={(await events).map(({id,name,start})=>({id,name,start}))} weekly={weekly} serverFacet={calendarFacet(resolvedSearchParams) || state.hadInvalidMonth} range={range} initialMonth={range ? currentMonth : state.month} initialPlatform={platform} initialFuture={range==='last30' ? false : future}
    initialSelection={eventSelection(params)} initialView={calendarView(resolvedSearchParams?.status)} initialMonthData={initialMonthData} today={today} currentMonth={currentMonth} /></>;
}
