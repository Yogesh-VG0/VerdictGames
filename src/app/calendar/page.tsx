import GradientText from "@/components/ui/GradientText";
import { EventCards } from '@/components/CalendarPreview';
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
  const releasesOnly=resolvedSearchParams?.view==='releases';
  const tabs=<header className="mx-auto max-w-[1400px] px-4 pt-6 lg:px-6">
    <h1 className="text-3xl font-bold tracking-tight"><GradientText text="Calendar" gradient="var(--rail-anticipated)"/></h1>
    <p className="mt-1 text-sm text-secondary">{eventsOnly ? 'Upcoming and past showcases in your local time.' : releasesOnly ? 'Release dates by game and platform.' : 'Game launches and showcases, together by date.'}</p>
    <nav aria-label="Calendar views" className="vg-tabs">
      {['All','Game releases','Events'].map((label,i)=><Link key={label} prefetch={false} href={['/calendar','/calendar?view=releases','/calendar?view=events'][i]}
        aria-current={(eventsOnly?2:releasesOnly?1:0)===i?'page':undefined}>{label}</Link>)}
    </nav>
  </header>;
  const events=releasesOnly ? Promise.resolve([]) : calendarEvents();
  if(eventsOnly){
    const items=[...await events].sort((a,b)=>a.start-b.start);
    const upcoming=items.filter(item=>(item.end??item.start)>=now.getTime());
    const past=items.filter(item=>(item.end??item.start)<now.getTime()).reverse();
    return <>{tabs}<div className="mx-auto max-w-[1400px] px-4 pb-8 lg:px-6">
      {upcoming.length ? <section className="mb-8">
        <h2 className="py-4 text-lg font-semibold">Coming up <span className="text-sm font-normal text-secondary">{upcoming.length}</span></h2>
        <EventCards items={upcoming} now={now.getTime()}/>
      </section> : <div className="my-6 rounded-2xl border border-border bg-surface p-8 text-center">
        <p className="font-semibold">No showcases are scheduled right now</p>
        <p className="mt-1 text-sm text-secondary">New dates appear here as organisers announce them.</p>
        <Link prefetch={false} href="/calendar?view=releases" className="mt-3 inline-flex min-h-11 items-center font-semibold text-accent">See game releases</Link>
      </div>}
      {past.length>0 && <details className="mb-8" open={!upcoming.length}>
        <summary className="w-fit cursor-pointer py-3 text-lg font-semibold focus-visible:outline-2 focus-visible:outline-accent">Past events <span className="text-sm font-normal text-secondary">{past.length}</span></summary>
        <div className="pt-2"><EventCards items={past} now={now.getTime()}/></div>
      </details>}
    </div></>;
  }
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
  return <>{tabs}<CalendarClientPage releasesOnly={releasesOnly} showcases={await events} weekly={weekly} serverFacet={calendarFacet(resolvedSearchParams) || state.hadInvalidMonth} range={range} initialMonth={range ? currentMonth : state.month} initialPlatform={platform} initialFuture={range==='last30' ? false : future}
    initialSelection={eventSelection(params)} initialView={calendarView(resolvedSearchParams?.status)} initialMonthData={initialMonthData} today={today} currentMonth={currentMonth} now={now.getTime()} /></>;
}
