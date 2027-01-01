"use client";

import RowEnd from '@/components/RowEnd';
import type { DeveloperHub } from "@/lib/api";
import GameCard from "@/components/GameCard";
import FadeInSection from "@/components/FadeInSection";
import ScoreRing from "@/components/ui/ScoreRing";
import { StudioLogo } from './StudioLogo';
import Link from "next/link";
import { useState } from "react";

type DeveloperPageHub = Pick<DeveloperHub, "name" | "gameCount" | "averageScore"> & {
  games: Omit<DeveloperHub["games"][number], "verdictSummary">[];
};

interface Props {
  initialHub: DeveloperPageHub;
  logo?: string;
}

// The server has already loaded and validated this public snapshot. Do not
// replace it on mount with a previous navigation's browser query cache.
export default function DeveloperClientPage({ initialHub: hub, logo }: Props) {
  const [requested, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(hub.games.length / 24));
  const page = Math.min(requested, pages);
  function changePage(next: number) {
    setPage(next);
    document.getElementById('studio-games')?.focus({preventScroll:true});
    document.getElementById('studio-games')?.scrollIntoView({block:'start'});
  }
  return (
    <div className="max-w-[1400px] mx-auto px-4 py-3 space-y-4 sm:py-8 sm:space-y-6 page-enter">
      {process.env.NEXT_PUBLIC_VERDICT_CHARTS === '1' && (
        <Link href="/developers" prefetch={false} className="inline-flex min-h-11 items-center text-sm font-medium text-accent hover:underline">All studios</Link>
      )}
      {/* Hero */}
      <FadeInSection>
        <div
          className="flex items-center gap-3"
        >
          <StudioLogo name={hub.name} logo={logo}/>
          <div className="min-w-0">
            <h1 className="text-2xl font-bold text-foreground [overflow-wrap:anywhere] sm:text-4xl">{hub.name}</h1>
            <p className="mt-1 text-sm text-secondary">{hub.gameCount} game{hub.gameCount !== 1 ? "s" : ""}{!(hub.averageScore != null && hub.averageScore > 0) && " · No rated games yet"}</p>
          </div>
          {hub.averageScore != null && hub.averageScore > 0 && (
            <div className="ml-auto flex shrink-0 items-center gap-2.5">
              <span className="text-right text-xs leading-tight text-secondary">Average<br />Verdict</span>
              <ScoreRing score={Math.round(hub.averageScore)} size={60} strokeWidth={4} />
            </div>
          )}
        </div>
      </FadeInSection>

      {/* Games */}
      <FadeInSection>
        <h2 className="sr-only" aria-live="polite">Games by {hub.name}, page {page} of {pages}</h2>
        <div id="studio-games" tabIndex={-1} className="vg-game-grid scroll-mt-24">
          {hub.games.slice((page-1)*24,page*24).map((game, i) => (
            <div key={game.id}>
              <GameCard game={game} priority={i === 0} className="h-full" />
            </div>
          ))}
          {page===pages && <RowEnd count={hub.games.length-(page-1)*24} title="Looking for another studio?" href="/developers" label="All developers" />}
        </div>
        {pages>1 && <nav aria-label="Studio games" className="mt-6 flex items-center justify-center gap-5">
          <button className="text-accent disabled:text-secondary" disabled={page===1} onClick={()=>changePage(page-1)}>Previous</button>
          <span>{page} / {pages}</span>
          <button className="text-accent disabled:text-secondary" disabled={page===pages} onClick={()=>changePage(page+1)}>Next</button>
        </nav>}
      </FadeInSection>
    </div>
  );
}
