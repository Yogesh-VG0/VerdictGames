"use client";

import { selectGamingNews } from '@/lib/utils/news-relevance';
import { useState, useMemo, useRef, useEffect } from "react";
import { preconnect } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import Pagination from "@/components/ui/Pagination";
import { newsPage, newsHref } from "./news-page";
import type { GXNewsItem } from "@/lib/types";
import { Newspaper } from "lucide-react";
import { newsPublisher } from "@/components/newsPublisher";

import { getGXNewsSnapshot } from "@/lib/api";

import GradientText from "@/components/ui/GradientText";
import HeroImage from "@/components/ui/HeroImage";
import SafeImage from "@/components/ui/SafeImage";

// Native lazy-loading can fetch several screens of full-resolution originals.
// Reserve the space from first paint and request compact artwork near the viewport.
function NewsArtwork({ image, lead, featured }: { image: string; lead: boolean; featured: boolean }) {
  const frame = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(lead);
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
    <div ref={frame} className={lead ? "relative aspect-video overflow-hidden bg-surface-2"
      : "relative aspect-video w-24 shrink-0 overflow-hidden rounded-lg bg-surface-2 sm:w-28 " +
        (featured ? "md:w-full md:rounded-none" : "")}>
      {(lead || near) && <HeroImage src={image} alt="" eager={lead} background={!lead}
        sizes={lead ? "(max-width: 767px) 100vw, 33vw" : featured ? "(max-width: 767px) 112px, 33vw" : "112px"}
        className="motion-safe:group-hover:scale-[1.03] transition-transform duration-200"
        fallback={<Newspaper className="size-6 text-secondary" aria-hidden="true" />} />}
    </div>
  );
}

function NewsCard({ article, index }: { article: GXNewsItem; index: number }) {
  const lead = index === 0;
  const featured = index < 3;
  return (
    <a href={article.url} target="_blank" rel="noopener noreferrer"
      className={"group overflow-hidden rounded-xl border border-border bg-surface transition-colors hover:border-accent/60 " +
        (lead ? "block" : "flex items-center gap-3 p-3 " + (featured ? "md:block md:p-0" : ""))}>
      <NewsArtwork image={article.image} lead={lead} featured={featured} />
      <div className={"min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere] " +
        (lead ? "p-4 space-y-2" : featured ? "md:p-4 md:space-y-2" : "")}>
        <h2 className={"font-semibold leading-snug text-foreground group-hover:text-accent " +
          (lead ? "text-base sm:text-lg" : "text-sm " + (featured ? "md:text-lg" : ""))}>
          {article.title}
        </h2>
        <div className="flex items-center gap-2 text-xs text-secondary">
          {lead && article.publisherFavicon && <SafeImage src={article.publisherFavicon} alt=""
            width={14} height={14} className="rounded-sm" fetchPriority="low" />}
          <span>{newsPublisher(article.publisherName, article.url)}</span>
        </div>
        {article.related && article.related.length > 0 && (
          <div className="flex flex-wrap gap-1 pt-1">
            {article.related.slice(0, featured ? 3 : 2).map(rel => (
              <span key={rel.url} className="rounded-md bg-surface-2 px-2 py-0.5 text-xs text-secondary">
                {newsPublisher(rel.name, rel.url)}
              </span>
            ))}
          </div>
        )}
      </div>
    </a>
  );
}

export default function NewsPage() {
  preconnect("https://assets.news.gxcorner.games");
  const heading = useRef<HTMLHeadingElement>(null);
  const [search, setSearch] = useState(() => typeof window === "undefined" ? "" : window.location.search);
  useEffect(() => {
    const restore = () => setSearch(window.location.search);
    window.addEventListener("popstate", restore);
    window.addEventListener("pageshow", restore);
    return () => {
      window.removeEventListener("popstate", restore);
      window.removeEventListener("pageshow", restore);
    };
  }, []);
  function navigate(source: string, page: number, focus = false) {
    const href = newsHref(source, page);
    if (href === location.pathname + location.search) return;
    window.history.pushState(null, "", href);
    setSearch(window.location.search);
    if (focus) {
      heading.current?.focus({preventScroll:true});
      window.scrollTo({top:0, behavior:"instant"});
    }
  }

  // The API routes provide a shared five-minute CDN cache.
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["gx-news-full"],
    queryFn: async ({ signal }) => {
      const results = await Promise.allSettled([
        getGXNewsSnapshot("popular", signal),
        getGXNewsSnapshot("feed", signal),
      ]);
      const available = results
        .filter((result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof getGXNewsSnapshot>>> => result.status === "fulfilled")
        .map((result) => result.value);
      if (available.length === 0) {
        throw new Error("Gaming news is temporarily unavailable.");
      }
      const timestamps = available.flatMap(result => result.fetchedAt === null ? [] : [result.fetchedAt]);
      return {
        articles: selectGamingNews(available.flatMap(result => result.articles).filter(article => article.image?.trim())),
        checkedAt: timestamps.length === available.length ? Math.min(...timestamps) : null,
        saved: available.some(result => result.saved),
        partial: available.length < results.length,
      };
    },
    staleTime: 5 * 60 * 1000,
    retry: false,
    refetchOnMount: true,
  });
  const { selected, publishers, items, page, pages, total, start } = useMemo(
    () => newsPage(data?.articles ?? [], search), [data, search]
  );

  return (
    <div className="max-w-[1400px] mx-auto px-4 py-4 sm:py-6 space-y-4 page-enter">
      {/* Header */}
      <div className="space-y-1">
        <h1 ref={heading} tabIndex={-1} className="text-2xl sm:text-3xl font-bold text-foreground flex items-center gap-3">
          <Newspaper className="w-7 h-7 text-accent" />
          <GradientText
            text="Gaming News"
            gradient="linear-gradient(90deg, #14b8a6 0%, #06b6d4 25%, #3b82f6 50%, #06b6d4 75%, #14b8a6 100%)"
          />
        </h1>
        {data?.checkedAt != null ? (
          <p className="text-sm text-secondary">Feeds checked{' '}
            <time dateTime={new Date(data.checkedAt).toISOString()}>
              {new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(data.checkedAt)}
            </time>
          </p>
        ) : isLoading ? <div className="h-5" aria-hidden="true" /> : null}
        {data && (data.partial || data.saved) && (
          <p role="status" className="text-sm text-secondary">
            {data.partial ? 'Some news sources are temporarily unavailable. ' : ''}
            {data.saved ? 'Showing stories from a saved feed.' : ''}
          </p>
        )}
      </div>

      <div className="flex min-h-11 flex-wrap items-center justify-between gap-2">
        {publishers.length > 1 && (
          <select className="vg-select min-h-11 max-w-full text-sm" aria-label="News source" value={selected}
            onChange={event => navigate(event.target.value, 1)}>
            <option value="All">All sources</option>
            {publishers.map(name => <option key={name}>{name}</option>)}
          </select>
        )}
        <span role="status" className="text-sm text-secondary">
          {isLoading ? "Loading news…" : data ? (pages > 1 ? `${start + 1}–${start + items.length} of ` : "") + total + (total === 1 ? " article" : " articles") : null}
        </span>
      </div>

      {isLoading ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3" aria-hidden="true">
          {Array.from({ length: 9 }, (_, index) => (
            <div key={index} className={"rounded-xl border border-border bg-surface motion-safe:animate-pulse " +
              (!index ? "overflow-hidden" : index < 3 ? "h-24 overflow-hidden md:h-auto" : "h-24 md:col-span-3")}>
              {index < 3 && <div className="aspect-video bg-surface-2" />}
              <div className="m-4 h-16 rounded-lg bg-surface-2" />
            </div>
          ))}
        </div>
      ) : (
        <>
          {items.length > 0 && <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {items.slice(0, 3).map((article, index) => <NewsCard key={article.url} article={article} index={index} />)}
          </div>}
          {items.length > 3 && <div className="grid gap-3 lg:grid-cols-2">
            {items.slice(3).map((article, i) => <NewsCard key={article.url} article={article} index={i + 3} />)}
          </div>}
          <Pagination currentPage={page} totalPages={pages} pageHref={next => newsHref(selected, next)}
            onPageChange={next => navigate(selected, next, true)} />
        </>
      )}

      {/* Empty state */}
      {!isLoading && isError && !data && (
        <div role="status" className="py-16 text-center space-y-3">
          <p className="text-secondary">Gaming news is temporarily unavailable.</p>
          <button type="button" onClick={() => void refetch()} className="text-sm text-accent hover:underline">
            Try again
          </button>
        </div>
      )}
      {!isLoading && data && total === 0 && (
        <div className="py-16 text-center">
          <Newspaper className="w-12 h-12 text-tertiary mx-auto mb-3" />
          <p className="text-secondary">No articles found.</p>
          {selected !== "All" && (
            <button
              onClick={() => navigate("All", 1)}
              className="mt-3 text-xs text-accent hover:underline"
            >
              Clear filter
            </button>
          )}
        </div>
      )}

      {/* Attribution */}
      <p className="text-center text-xs text-secondary pt-4">
        News data powered by{" "}
        <a
          href="https://gxcorner.games"
          target="_blank"
          rel="noopener noreferrer"
          className="text-accent underline underline-offset-2"
        >
          GX Corner
        </a>
      </p>
    </div>
  );
}
