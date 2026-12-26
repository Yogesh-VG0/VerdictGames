"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Newspaper } from "lucide-react";
import type { GXNewsItem } from "@/lib/types";
import HeroImage from "@/components/ui/HeroImage";

function Artwork({ story, lead, feature, priority }: {
  story: GXNewsItem; lead: boolean; feature: boolean; priority: boolean;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(priority);
  useEffect(() => {
    const target = frame.current;
    if (!target || near) return;
    if (!window.IntersectionObserver) {
      const task = requestAnimationFrame(() => setNear(true));
      return () => cancelAnimationFrame(task);
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setNear(true);
        observer.disconnect();
      }
    }, { rootMargin: "160px 0px" });
    observer.observe(target);
    return () => observer.disconnect();
  }, [near]);

  return (
    <div ref={frame} className={"relative aspect-video shrink-0 overflow-hidden rounded-lg bg-surface-2 " +
      (lead ? "w-full" : feature ? "w-[29%] sm:w-36 md:w-full" : "w-[29%] sm:w-36 lg:w-32 xl:w-40")}>
      {(near || priority) && <HeroImage src={story.image} alt="" eager={priority} background={!priority}
        sizes={lead ? "(max-width: 767px) 100vw, 33vw" : feature ? "(max-width: 767px) 29vw, 33vw" : "(max-width: 639px) 29vw, 160px"}
        className="motion-safe:group-hover:scale-[1.03] transition-transform duration-200"
        fallback={<Newspaper className="size-6 text-secondary" aria-hidden="true" />} />}
    </div>
  );
}

function Story({ story, feature = false, lead = false, home }: {
  story: GXNewsItem; feature?: boolean; lead?: boolean; home: boolean;
}) {
  const Heading = home ? "h3" : "h2";
  return (
    <article className={"group relative min-w-0 " + (feature ? "" : "border-t border-border py-3 lg:py-4")}>
      <div className={lead ? "block" : "flex items-start gap-3 sm:gap-4 " + (feature ? "md:block" : "")}>
        <Artwork story={story} lead={lead} feature={feature} priority={lead && !home} />
        <div className={"min-w-0 flex-1 " + (lead ? "pt-3" : feature ? "md:pt-3" : "")}>
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-secondary">
            <span className="truncate">{story.publisherName}</span>
            <ArrowUpRight aria-hidden="true" className="size-4 shrink-0 group-hover:text-accent" />
          </div>
          <Heading className={"mt-1 [overflow-wrap:anywhere] text-foreground " +
            (lead ? "text-xl font-bold leading-snug tracking-tight" :
              feature ? "text-sm font-semibold leading-snug sm:text-base md:text-lg md:font-bold xl:text-xl" :
                "text-sm font-semibold leading-snug sm:text-base")}>
            <a href={story.url} target="_blank" rel="noopener noreferrer"
              className="after:absolute after:inset-0 after:rounded-lg group-hover:text-accent focus-visible:after:outline-2 focus-visible:after:outline-accent focus-visible:after:outline-offset-2">
              {story.title}
              <span className="sr-only"> at {story.publisherName} (opens in a new tab)</span>
            </a>
          </Heading>
          {!!story.related?.length && (
            <div className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-secondary">
              <span>Related coverage</span>
              {story.related.map(link => <a key={link.url} href={link.url} target="_blank"
                rel="noopener noreferrer" className="relative z-10 inline-flex min-h-8 items-center text-accent underline underline-offset-4">
                {link.name}<span className="sr-only"> (opens in a new tab)</span>
              </a>)}
            </div>
          )}
        </div>
      </div>
    </article>
  );
}

export function NewsGrid({ stories, home = false, collapsed = false }: {
  stories: GXNewsItem[]; home?: boolean; collapsed?: boolean;
}) {
  const features = stories.slice(0, 3);
  const more = stories.slice(3);
  if (!features.length) return null;
  return (
    <div className="space-y-5 md:space-y-7">
      <div className={"grid gap-4 md:gap-5 " + (features.length === 3 ? "md:grid-cols-3" :
        features.length === 2 ? "md:grid-cols-2" : "mx-auto max-w-3xl")}>
        {features.map((story, index) =>
          <Story key={story.url} story={story} feature lead={index === 0} home={home} />)}
      </div>
      {more.length > 0 && <div className="grid gap-x-7 lg:grid-cols-2 lg:auto-rows-fr">
        {more.map((story, index) => (
          <div key={story.url} className={(collapsed && index >= 4 ? "hidden lg:block " : "") +
            (index === more.length - 1 && more.length % 2 ? "lg:col-span-2" : "")}>
            <Story story={story} home={home} />
          </div>
        ))}
      </div>}
    </div>
  );
}

export function NewsStatus({ data, failed }: {
  data: { checkedAt: number | null; partial: boolean; saved: boolean }; failed: boolean;
}) {
  const checked = data.checkedAt;
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-secondary sm:text-sm" role="status">
      {checked != null && <span>Feeds checked{" "}
        <time dateTime={new Date(checked).toISOString()}>
          {new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(checked)}
        </time>
      </span>}
      {failed ? <span>Refresh failed. Showing the last available stories.</span> :
        data.partial && <span>Some news sources are temporarily unavailable.</span>}
      {data.saved && !failed && <span>Showing stories from a saved feed.</span>}
    </div>
  );
}
