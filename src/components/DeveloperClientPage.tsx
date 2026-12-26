"use client";

import type { DeveloperHub } from "@/lib/api";
import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { getDeveloperHub } from "@/lib/api";
import GameCard from "@/components/GameCard";
import FadeInSection from "@/components/FadeInSection";
import ScoreRing from "@/components/ui/ScoreRing";
import { Skeleton } from "@/components/ui/Skeleton";
import { Building2 } from "lucide-react";
import Link from "next/link";
import PixelButton from "@/components/ui/PixelButton";

type DeveloperPageHub = Pick<DeveloperHub, "name" | "gameCount" | "averageScore"> & {
  games: Omit<DeveloperHub["games"][number], "verdictSummary">[];
};

interface Props {
  slug: string;
  initialHub: DeveloperPageHub;
}

export default function DeveloperClientPage({ slug, initialHub }: Props) {

  const { data: hub, isLoading } = useQuery<DeveloperPageHub | null>({
    queryKey: ["developer", slug],
    queryFn: () => getDeveloperHub(slug),
    initialData: initialHub,
    staleTime: 60 * 60 * 1000,
  });

  if (isLoading) {
    return (
      <div className="max-w-6xl mx-auto px-4 py-8 space-y-8">
        <div className="space-y-3">
          <Skeleton className="h-8 w-64" />
          <Skeleton className="h-5 w-96" />
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} className="aspect-[3/4] rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  if (!hub) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center text-center space-y-4">
        <Building2 aria-hidden="true" className="size-12 text-accent" />
        <h2 className="text-xl font-bold text-foreground">Developer not found</h2>
        <p className="text-sm text-secondary">
          We don&apos;t have data for this developer yet.
        </p>
        <Link href="/" prefetch={false}>
          <PixelButton as="span" variant="secondary">Back to Home</PixelButton>
        </Link>
      </div>
    );
  }

  const single = hub.games.length === 1;
  return (
    <div className={`${single ? "max-w-[320px] sm:max-w-4xl" : "max-w-6xl"} mx-auto px-4 py-3 space-y-4 sm:py-8 sm:space-y-6 page-enter`}>
      {process.env.NEXT_PUBLIC_VERDICT_CHARTS === '1' && (
        <Link href="/developers" prefetch={false} className="inline-flex min-h-11 items-center text-sm font-medium text-accent hover:underline">All studios</Link>
      )}
      {/* Hero */}
      <FadeInSection>
        <motion.div
          initial={false}
          animate={{ opacity: 1, y: 0 }}
          className="flex items-center justify-between gap-4"
        >
          <div className="min-w-0">
            <h1 className="text-2xl font-bold text-foreground [overflow-wrap:anywhere] sm:text-4xl">{hub.name}</h1>
            <p className={single ? "sr-only sm:not-sr-only sm:mt-1 sm:text-sm sm:text-secondary" : "mt-1 text-sm text-secondary"}>{hub.gameCount} game{hub.gameCount !== 1 ? "s" : ""}{!(hub.averageScore != null && hub.averageScore > 0) && " · No rated games yet"}</p>
          </div>
          {!single && hub.averageScore != null && hub.averageScore > 0 && (
            <div className="flex shrink-0 items-center gap-2.5">
              <span className="text-right text-xs leading-tight text-secondary">Average<br />Verdict</span>
              <ScoreRing score={Math.round(hub.averageScore)} size={60} strokeWidth={4} />
            </div>
          )}
        </motion.div>
      </FadeInSection>

      {single ? <GameCard game={hub.games[0]} variant="studio" priority /> : (
        <FadeInSection>
          <h2 className="sr-only">Games by {hub.name}</h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
            {hub.games.map((game, i) => (
              <motion.div
                key={game.id}
                initial={false}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: i * 0.05, duration: 0.3 }}
              >
                <GameCard game={game} priority={i < 4} className="h-full" />
              </motion.div>
            ))}
          </div>
        </FadeInSection>
      )}
    </div>
  );
}
