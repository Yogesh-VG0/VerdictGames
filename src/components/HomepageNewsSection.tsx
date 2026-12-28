"use client";

import { useState } from "react";
import { Newspaper } from "lucide-react";
import { useNews } from "@/lib/services/news-query";
import { NewsGrid, NewsStatus } from "@/components/NewsGrid";
import SectionHeader from "@/components/SectionHeader";
import LazySection from "@/components/LazySection";

function Stories() {
  const [expanded, setExpanded] = useState(false);
  const { data, isError, isLoading, refetch } = useNews();

  if (isLoading) return (
    <div role="status" className="min-h-[300px] rounded-lg bg-surface p-4 text-sm text-secondary">
      Loading news…
    </div>
  );

  return (
    <>
      {data && <div className="mb-4"><NewsStatus data={data} failed={isError} /></div>}
      {!data?.articles.length ? (
        <p className="text-sm text-secondary">
          {isError ? "Gaming news is temporarily unavailable." : "No stories are available right now."}
          {isError && (
            <button type="button" onClick={refetch} className="ml-3 min-h-11 text-accent hover:underline">
              Retry news
            </button>
          )}
        </p>
      ) : (
        <>
          <NewsGrid stories={data.articles.slice(0, 13)} home collapsed={!expanded} />
          {data.articles.length > 7 && !expanded && (
            <button type="button" onClick={() => setExpanded(true)}
              className="mt-3 min-h-11 w-full rounded-xl border border-border bg-surface px-4 text-sm font-medium text-secondary transition-colors hover:border-accent/40 hover:text-foreground lg:hidden">
              Show more stories
            </button>
          )}
        </>
      )}
    </>
  );
}

export default function HomepageNewsSection() {
  return (
    <section className="mx-auto max-w-[1400px] px-4 py-8">
      <SectionHeader title="Gaming News" icon={<Newspaper className="size-5" />}
        gradient="var(--rail-news)" href="/news" linkLabel="View all news" />
      <LazySection minHeight="300px" rootMargin="800px 0px">
        <Stories />
      </LazySection>
    </section>
  );
}
