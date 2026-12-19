import { Rocket } from "lucide-react";
import FadeInSection from "@/components/FadeInSection";
import HorizontalScroll from "@/components/HorizontalScroll";
import SectionHeader from "@/components/SectionHeader";
import CatalogueCardArtwork from "@/components/CatalogueCardArtwork";
import { upcomingGameHref } from "@/lib/utils/artwork";
import CatalogueCardDestination from "@/components/CatalogueCardDestination";
import RawgInterest from "@/components/RawgInterest";
import { PlatformMarks } from "@/components/ui/PlatformIcon";
import { formatReleaseTiming, resolveReleaseTiming } from "@/lib/utils/release-timing";
import type { HomepageAnticipatedGame } from "@/lib/services/homepage";

interface HomepageMostAnticipatedSectionProps {
  games: HomepageAnticipatedGame[];
}

export default function HomepageMostAnticipatedSection({ games }: HomepageMostAnticipatedSectionProps) {
  if (games.length === 0) return null;

  return (
    <section className="py-8 sm:py-10" aria-label="Most Anticipated">
      <div className="max-w-[1400px] mx-auto px-4">
        <FadeInSection>
          <SectionHeader
            title="Most Anticipated"
            href="/explore?type=best-of-year&sort=want-to-play"
            linkLabel="See all"
            icon={<Rocket className="w-5 h-5" />}
            subtitle="Upcoming games and Early Access launches selected by RAWG want-to-play counts"
            gradient="linear-gradient(90deg, #06b6d4 0%, #3b82f6 25%, #8b5cf6 50%, #06b6d4 75%, #3b82f6 100%)"
          />
          <HorizontalScroll snap>
            {games.map((game) => {
              const timing = game.releaseTiming ?? resolveReleaseTiming(game.released, { upcoming: true, tba: game.tba });
              return (
                <article key={game.slug} className="group flex w-60 shrink-0 snap-start flex-col overflow-hidden rounded-2xl border border-border bg-surface hover:border-border-hover sm:w-72 lg:w-80">
                <CatalogueCardDestination href={upcomingGameHref(game)}
                  className="flex flex-1 flex-col focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
                  <CatalogueCardArtwork image={game.image} imageKind={game.imageKind} layout="landscape" />
                  <div className="flex flex-1 flex-col gap-1 p-3">
                    <h3 className="catalogue-card-title line-clamp-2 break-words text-sm font-bold leading-5 text-foreground" title={game.name}>{game.name}</h3>
                    <div className="flex items-baseline justify-between gap-2 text-xs leading-4">
                      <p className="min-w-0 truncate text-secondary">{game.genres.slice(0, 2).join(" · ")}</p>
                      <p className="shrink-0 font-medium text-foreground">{game.releaseWindow ?? formatReleaseTiming(timing)}</p>
                    </div>
                    {game.earlyAccess && <p className="text-[11px] leading-4 text-secondary">Early Access · full release pending</p>}
                    <PlatformMarks platforms={game.platforms ?? []} className="mt-auto text-secondary" />
                  </div>
                </CatalogueCardDestination>
                <RawgInterest added={game.added} toplay={game.toplay} className="border-t border-border px-2.5" />
                </article>
              );
            })}
          </HorizontalScroll>
        </FadeInSection>
      </div>
    </section>
  );
}
