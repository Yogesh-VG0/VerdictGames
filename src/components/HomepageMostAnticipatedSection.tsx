import { Rocket } from "lucide-react";
import FadeInSection from "@/components/FadeInSection";
import HorizontalScroll from "@/components/HorizontalScroll";
import SectionHeader from "@/components/SectionHeader";
import CatalogueCardArtwork from "@/components/CatalogueCardArtwork";
import { upcomingGameHref } from "@/lib/utils/artwork";
import CatalogueCardDestination from "@/components/CatalogueCardDestination";
import { PlatformMarks } from "@/components/ui/PlatformIcon";
import { formatReleaseTiming, resolveReleaseTiming } from "@/lib/utils/release-timing";
import type { HomepageAnticipatedGame } from "@/lib/services/homepage";

interface HomepageMostAnticipatedSectionProps {
  games: HomepageAnticipatedGame[];
}

export default function HomepageMostAnticipatedSection({ games }: HomepageMostAnticipatedSectionProps) {
  if (games.length === 0) return null;

  return (
    <section className="py-6 sm:py-8" aria-label="Most Anticipated">
      <div className="max-w-[1400px] mx-auto px-4">
        <FadeInSection>
          <SectionHeader
            title="Most Anticipated"
            className="sm:mb-4"
            href="/explore?type=best-of-year&sort=want-to-play"
            linkLabel="Full chart"
            icon={<Rocket className="w-5 h-5" />}
            subtitle="Selected from RAWG’s want-to-play chart, including upcoming full releases."
            gradient="linear-gradient(90deg, #06b6d4 0%, #3b82f6 25%, #8b5cf6 50%, #06b6d4 75%, #3b82f6 100%)"
          />
          <HorizontalScroll snap>
            {games.map((game) => {
              const timing = game.releaseTiming ?? resolveReleaseTiming(game.released, { upcoming: true, tba: game.tba });
              return (
                <article key={game.slug} className="group flex w-60 shrink-0 snap-start flex-col overflow-hidden rounded-2xl border border-border bg-surface hover:border-border-hover sm:w-64 lg:w-[17rem]">
                <CatalogueCardDestination href={upcomingGameHref(game)}
                  className="flex flex-1 flex-col focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
                  <CatalogueCardArtwork image={game.image} imageKind={game.imageKind} layout="landscape" sizes="(max-width: 639px) 240px, (max-width: 1023px) 256px, 272px" />
                  <div className="flex flex-1 flex-col gap-1.5 px-3 py-2.5">
                    <h3 className="line-clamp-2 text-sm font-bold leading-5 text-foreground" title={game.name}>{game.name}</h3>
                    <div className="mt-auto flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1 text-xs leading-4">
                      <p className="min-w-0 truncate text-secondary">{game.genres.slice(0, 2).join(" · ")}</p>
                      <p className="shrink-0 font-medium text-foreground">{game.releaseWindow ?? formatReleaseTiming(timing)}</p>
                    </div>
                    {(game.earlyAccess || Boolean(game.platforms?.length)) && (
                      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                        <PlatformMarks platforms={game.platforms ?? []} className="text-secondary" />
                        {game.earlyAccess && <span className="rounded bg-accent/10 px-1.5 py-0.5 text-[11px] font-medium text-accent"
                          title="Full release pending">Early Access<span className="sr-only">, full release pending</span></span>}
                      </div>
                    )}
                  </div>
                </CatalogueCardDestination>
                </article>
              );
            })}
          </HorizontalScroll>
        </FadeInSection>
      </div>
    </section>
  );
}
