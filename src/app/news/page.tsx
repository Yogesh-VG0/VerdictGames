"use client";

import { NewsGrid, NewsStatus } from '@/components/NewsGrid';
import { useNews } from '@/lib/services/news-query';
import { useState, useMemo, useRef, useEffect } from "react";
import { preconnect } from "react-dom";
import Pagination from "@/components/ui/Pagination";
import { newsPage, newsHref } from "./news-page";
import { Newspaper } from "lucide-react";
import GradientText from "@/components/ui/GradientText";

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

  const { data, isLoading, isError, refetch } = useNews();
  const { selected, publishers, items, page, pages, total, start } = useMemo(
    () => newsPage(data?.articles ?? [], search), [data, search]
  );

  return (
    <div className="max-w-[1400px] mx-auto px-4 py-4 sm:py-6 space-y-4 page-enter">
      {/* Header */}
      <div className="space-y-1">
        <h1 ref={heading} tabIndex={-1} className="text-2xl sm:text-3xl font-bold text-foreground flex items-center gap-3">
          <Newspaper className="w-7 h-7 text-accent" />
          <GradientText text="Gaming News" gradient="var(--rail-news)" />
        </h1>
        {data ? <NewsStatus data={data} failed={isError} /> : <div className="h-5" aria-hidden="true" />}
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
        <div className="space-y-5 md:space-y-7 motion-safe:animate-pulse" aria-hidden="true">
          <div className="grid gap-4 md:grid-cols-3 md:gap-5">
            {[0, 1, 2].map(index => (
              <div key={index} className={index ? "flex items-start gap-3 sm:gap-4 md:block" : ""}>
                <div className={"aspect-video shrink-0 rounded-lg bg-surface-2 " +
                  (index ? "w-[29%] sm:w-36 md:w-full" : "w-full")} />
                <div className={"h-16 flex-1 rounded-lg bg-surface-2 " + (index ? "md:mt-3" : "mt-3")} />
              </div>
            ))}
          </div>
          <div className="grid gap-x-7 lg:grid-cols-2">
            {Array.from({ length: 6 }, (_, index) => (
              <div key={index} className="flex items-start gap-3 border-t border-border py-3 sm:gap-4 lg:py-4">
                <div className="aspect-video w-[29%] shrink-0 rounded-lg bg-surface-2 sm:w-36 lg:w-32 xl:w-40" />
                <div className="h-16 flex-1 rounded-lg bg-surface-2" />
              </div>
            ))}
          </div>
        </div>
      ) : (
        <>
          <NewsGrid stories={items} />
          <Pagination currentPage={page} totalPages={pages} pageHref={next => newsHref(selected, next)}
            onPageChange={next => navigate(selected, next, true)} />
        </>
      )}

      {/* Empty state */}
      {!isLoading && isError && !data && (
        <div role="status" className="py-16 text-center space-y-3">
          <p className="text-secondary">Gaming news is temporarily unavailable.</p>
          <button type="button" onClick={() => void refetch()} className="min-h-11 text-sm text-accent hover:underline">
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
              className="mt-3 min-h-11 px-3 text-sm text-accent hover:underline"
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
