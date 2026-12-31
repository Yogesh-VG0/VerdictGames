"use client";

import type { DeveloperHub } from "@/lib/api";
import GameCard from "@/components/GameCard";
import FadeInSection from "@/components/FadeInSection";
import ScoreRing from "@/components/ui/ScoreRing";
import { StudioLogo } from './StudioLogo';
import Link from "next/link";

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
  return (
    <div className="max-w-6xl mx-auto px-4 py-3 space-y-4 sm:py-8 sm:space-y-6 page-enter">
      {process.env.NEXT_PUBLIC_VERDICT_CHARTS === '1' && (
        <Link href="/developers" prefetch={false} className="inline-flex min-h-11 items-center text-sm font-medium text-accent hover:underline">All studios</Link>
      )}
      {/* Hero */}
      <FadeInSection>
        <div
          className="flex items-center justify-between gap-4"
        >
          <StudioLogo name={hub.name} logo={logo}/>
          <div className="min-w-0">
            <h1 className="text-2xl font-bold text-foreground [overflow-wrap:anywhere] sm:text-4xl">{hub.name}</h1>
            <p className="mt-1 text-sm text-secondary">{hub.gameCount} game{hub.gameCount !== 1 ? "s" : ""}{!(hub.averageScore != null && hub.averageScore > 0) && " · No rated games yet"}</p>
          </div>
          {hub.averageScore != null && hub.averageScore > 0 && (
            <div className="flex shrink-0 items-center gap-2.5">
              <span className="text-right text-xs leading-tight text-secondary">Average<br />Verdict</span>
              <ScoreRing score={Math.round(hub.averageScore)} size={60} strokeWidth={4} />
            </div>
          )}
        </div>
      </FadeInSection>

      {/* Games */}
      <FadeInSection>
        <h2 className="sr-only">Games by {hub.name}</h2>
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
          {hub.games.map((game, i) => (
            <div key={game.id}>
              <GameCard game={game} priority={i < 4} className="h-full" />
            </div>
          ))}
        </div>
      </FadeInSection>
    </div>
  );
}
