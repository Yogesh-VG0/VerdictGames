"use client";

import { NewsGrid, NewsStatus } from '@/components/NewsGrid';
import { newsQuery } from '@/lib/services/news-query';
import { useState, useMemo, useRef, useEffect } from "react";
import { preconnect } from "react-dom";
import { useQuery } from "@tanstack/react-query";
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

  const { data, isLoading, isError, refetch } = useQuery(newsQuery);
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
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3" aria-hidden="true">
          {Array.from({ length: 9 }, (_, index) => (
            <div key={index} className={"rounded-xl bg-surface motion-safe:animate-pulse " +
              (!index ? "overflow-hidden" : index < 3 ? "h-24 overflow-hidden md:h-auto" : "h-24 md:col-span-3")}>
              {index < 3 && <div className="aspect-video bg-surface-2" />}
              <div className="m-4 h-16 rounded-lg bg-surface-2" />
            </div>
          ))}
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
