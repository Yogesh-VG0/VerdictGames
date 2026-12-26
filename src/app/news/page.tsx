"use client";

import { selectGamingNews } from '@/lib/utils/news-relevance';
import { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { Newspaper, Filter, ArrowLeft } from "lucide-react";
import { newsPublisher } from "@/components/newsPublisher";
import Link from "next/link";
import { getGXNewsSnapshot } from "@/lib/api";
import { cn } from "@/lib/utils";
import GradientText from "@/components/ui/GradientText";
import HeroImage from "@/components/ui/HeroImage";
import SafeImage from "@/components/ui/SafeImage";

export default function NewsPage() {
  const [selectedPublisher, setSelectedPublisher] = useState("All");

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
    refetchOnMount: "always",
  });
  const articles = data?.articles;

  // Extract unique publishers
  const publishers = useMemo(() => {
    if (!articles) return [];
    const set = new Set<string>();
    articles.forEach((a) => set.add(newsPublisher(a.publisherName, a.url)));
    return Array.from(set).sort();
  }, [articles]);

  // Filter
  const filtered = useMemo(() => {
    if (!articles) return [];
    if (selectedPublisher === "All") return articles;
    return articles.filter((a) => newsPublisher(a.publisherName, a.url) === selectedPublisher);
  }, [articles, selectedPublisher]);

  const featured = filtered.slice(0, 3);
  const rest = filtered.slice(3);

  return (
    <div className="max-w-[1400px] mx-auto px-4 py-6 sm:py-8 space-y-8 page-enter">
      {/* Header */}
      <div className="space-y-1">
        <div className="flex items-center gap-2 text-xs text-tertiary mb-3">
          <Link prefetch={false} href="/" className="hover:text-foreground transition-colors flex min-h-8 items-center gap-1">
            <ArrowLeft className="w-3.5 h-3.5" />
            Home
          </Link>
        </div>
        <h1 className="text-2xl sm:text-3xl font-bold text-foreground flex items-center gap-3">
          <Newspaper className="w-7 h-7 text-accent" />
          <GradientText
            text="Gaming News"
            gradient="linear-gradient(90deg, #14b8a6 0%, #06b6d4 25%, #3b82f6 50%, #06b6d4 75%, #14b8a6 100%)"
          />
        </h1>
        {data?.checkedAt != null && (
          <p className="text-sm text-secondary">Feeds checked{' '}
            <time dateTime={new Date(data.checkedAt).toISOString()}>
              {new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(data.checkedAt)}
            </time>
          </p>
        )}
        {data && (data.partial || data.saved) && (
          <p role="status" className="text-sm text-secondary">
            {data.partial ? 'Some news sources are temporarily unavailable. ' : ''}
            {data.saved ? 'Showing stories from a saved feed.' : ''}
          </p>
        )}
      </div>

      {/* Publisher filter chips */}
      {publishers.length > 1 && (
        <div className="space-y-2">
          <p id="news-source-label" className="text-[10px] uppercase tracking-wider text-tertiary font-medium flex items-center gap-1.5">
            <Filter className="w-3 h-3" />
            Source
          </p>
          <div role="group" aria-labelledby="news-source-label" className="flex gap-2 overflow-x-auto scrollbar-hide pb-1 -mx-4 px-4 sm:mx-0 sm:px-0">
            <button
              onClick={() => setSelectedPublisher("All")}
              aria-pressed={selectedPublisher === "All"}
              className={cn(
                "px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all",
                selectedPublisher === "All"
                  ? "bg-accent/20 text-accent border border-accent/30"
                  : "bg-surface-2 text-secondary hover:text-foreground border border-transparent"
              )}
            >
              All Sources
            </button>
            {publishers.map((p) => (
              <button
                key={p}
                onClick={() => setSelectedPublisher(p)}
                aria-pressed={selectedPublisher === p}
                className={cn(
                  "px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all",
                  selectedPublisher === p
                    ? "bg-accent/20 text-accent border border-accent/30"
                    : "bg-surface-2 text-secondary hover:text-foreground border border-transparent"
                )}
              >
                {p}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Count */}
      <div className="flex items-center justify-between">
        <span className="text-xs text-tertiary">
          {isLoading
            ? "Loading news…"
            : data ? `${filtered.length} article${filtered.length !== 1 ? "s" : ""}` : null}
        </span>
      </div>

      {/* Loading state */}
      {isLoading && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {Array.from({ length: 3 }).map((_, i) => (
              <div
                key={i}
                className="rounded-2xl border border-border bg-surface overflow-hidden"
              >
                <div className="aspect-video bg-surface-2 animate-pulse" />
                <div className="p-4 space-y-2">
                  <div className="h-4 w-3/4 bg-surface-2 rounded animate-pulse" />
                  <div className="h-3 w-1/2 bg-surface-2 rounded animate-pulse" />
                </div>
              </div>
            ))}
          </div>
          <div className="space-y-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <div
                key={i}
                className="flex items-center gap-3 rounded-xl border border-border bg-surface p-3"
              >
                <div className="w-24 h-16 bg-surface-2 rounded-lg animate-pulse shrink-0" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 w-3/4 bg-surface-2 rounded animate-pulse" />
                  <div className="h-3 w-1/3 bg-surface-2 rounded animate-pulse" />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Featured hero articles */}
      {!isLoading && featured.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {featured.map((article, idx) => (
            <motion.a
              key={article.id}
              href={article.url}
              target="_blank"
              rel="noopener noreferrer"
              initial={false}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5, delay: idx * 0.1 }}
              className="group block rounded-2xl border border-border bg-surface overflow-hidden hover:border-accent/30 hover:shadow-lg transition-all"
            >
              <div className="relative aspect-video overflow-hidden">
                {article.image ? (
                  <HeroImage
                    src={article.image}
                    alt={article.title}
                    sizes="(max-width: 768px) 100vw, 33vw"
                    className="group-hover:scale-105 transition-transform duration-500"
                    fallbackClassName="bg-surface-2"
                  />
                ) : (
                  <div className="w-full h-full bg-gradient-to-br from-accent/20 to-pixel-cyan/20 flex items-center justify-center">
                    <Newspaper className="w-8 h-8 text-accent/60" />
                  </div>
                )}
              </div>
              <div className="p-4 space-y-2">
                <h3 className="text-sm sm:text-base font-bold text-foreground line-clamp-2 group-hover:text-accent transition-colors leading-snug">
                  {article.title}
                </h3>
                <div className="flex items-center gap-2">
                  {article.publisherFavicon && (
                    <SafeImage
                      src={article.publisherFavicon}
                      alt=""
                      width={14}
                      height={14}
                      className="rounded-sm"
                    />
                  )}
                  <span className="text-xs text-tertiary">
                    {newsPublisher(article.publisherName, article.url)}
                  </span>
                </div>
                {/* Related stories */}
                {article.related && article.related.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {article.related.slice(0, 3).map((rel) => (
                      <span
                        key={rel.url}
                        className="text-[9px] text-tertiary bg-surface-2 px-2 py-0.5 rounded-full border border-border"
                      >
                        {newsPublisher(rel.name, rel.url)}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </motion.a>
          ))}
        </div>
      )}

      {/* Rest of articles in compact list */}
      {!isLoading && rest.length > 0 && (
        <div className="space-y-2">
          {rest.map((article, i) => (
            <motion.a
              key={article.id}
              href={article.url}
              target="_blank"
              rel="noopener noreferrer"
              initial={false}
              animate={{ opacity: 1, x: 0 }}
              transition={{ delay: Math.min(i * 0.03, 0.5), duration: 0.3 }}
              className="group flex items-center gap-3 rounded-xl border border-border bg-surface p-3 hover:border-accent/30 hover:bg-surface-2 transition-all"
            >
              <div className="relative w-24 h-16 sm:w-28 sm:h-[72px] shrink-0 rounded-lg overflow-hidden">
                {article.image ? (
                  <HeroImage
                    src={article.image}
                    alt=""
                    sizes="112px"
                    className="group-hover:scale-105 transition-transform duration-300"
                    fallbackClassName="bg-surface-2"
                  />
                ) : (
                  <div className="w-full h-full bg-gradient-to-br from-accent/10 to-pixel-cyan/10 flex items-center justify-center">
                    <Newspaper className="w-5 h-5 text-accent/60" />
                  </div>
                )}
              </div>
              <div className="flex-1 min-w-0 space-y-1">
                <p className="text-sm font-medium text-foreground line-clamp-2 group-hover:text-accent transition-colors">
                  {article.title}
                </p>
                <div className="flex items-center gap-1.5">
                  {article.publisherFavicon && (
                    <SafeImage
                      src={article.publisherFavicon}
                      alt=""
                      width={12}
                      height={12}
                      className="rounded-sm"
                    />
                  )}
                  <span className="text-[10px] text-tertiary">
                    {newsPublisher(article.publisherName, article.url)}
                  </span>
                </div>
                {/* Related stories pills */}
                {article.related && article.related.length > 0 && (
                  <div className="hidden sm:flex flex-wrap gap-1 pt-0.5">
                    {article.related.slice(0, 2).map((rel) => (
                      <span
                        key={rel.url}
                        className="text-[10px] text-tertiary bg-surface-2 px-1.5 py-0.5 rounded-full border border-border"
                      >
                        {newsPublisher(rel.name, rel.url)}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </motion.a>
          ))}
        </div>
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
      {!isLoading && data && filtered.length === 0 && (
        <div className="py-16 text-center">
          <Newspaper className="w-12 h-12 text-tertiary mx-auto mb-3" />
          <p className="text-secondary">No articles found.</p>
          {selectedPublisher !== "All" && (
            <button
              onClick={() => setSelectedPublisher("All")}
              className="mt-3 text-xs text-accent hover:underline"
            >
              Clear filter
            </button>
          )}
        </div>
      )}

      {/* Attribution */}
      <p className="text-center text-[10px] text-tertiary pt-4">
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
