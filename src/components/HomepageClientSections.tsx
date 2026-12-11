"use client";

import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import Link from "next/link";
import {
  getHomepageDeals,
  getHomepageRecommendations,
  getGXFreeToPlay,
} from "@/lib/api";
import { useAuth } from "@/hooks/useAuth";
import { cn } from "@/lib/utils";
import type { GameCardData } from "@/lib/types";
import FadeInSection from "@/components/FadeInSection";
import GameCard from "@/components/GameCard";
import HorizontalScroll from "@/components/HorizontalScroll";
import SectionHeader from "@/components/SectionHeader";
import { OrientedCardImage } from "@/components/CatalogueCardArtwork";
import GXDealCard from "@/components/GXDealCard";
import {
  HorizontalScrollSkeleton,
} from "@/components/ui/Skeleton";
import {
  Gem,
  Gamepad2,
  Sparkles,
  Tag,
  Gift,
  ExternalLink,
} from "lucide-react";

type DiscoverTab = "new" | "deals" | "free";

interface HomepageClientSectionsProps {
  initialRecommendations: GameCardData[];
  initialNewReleases: GameCardData[];
  shownGameSlugs: string;
}

const CARD_WIDTH = "shrink-0 w-44 sm:w-52 md:w-56 lg:w-60";

const DISCOVER_TABS: { label: string; value: DiscoverTab; icon: ReactNode }[] = [
  { label: "New Releases", value: "new", icon: <Sparkles className="w-4 h-4" /> },
  { label: "Deals", value: "deals", icon: <Tag className="w-4 h-4" /> },
  { label: "Free to Play", value: "free", icon: <Gift className="w-4 h-4" /> },
];

export default function HomepageClientSections({
  initialRecommendations,
  initialNewReleases,
  shownGameSlugs,
}: HomepageClientSectionsProps) {
  const { sessionId, loading } = useAuth();
  const [discoverTab, setDiscoverTab] = useState<DiscoverTab>("new");

  const personalized = useQuery({
    queryKey: ["personalized", sessionId, shownGameSlugs],
    queryFn: ({ signal }) => getHomepageRecommendations(shownGameSlugs, sessionId!, signal),
    enabled: !!sessionId,
    retry: false,
    staleTime: 5 * 60 * 1000,
  });

  const deals = useQuery({
    queryKey: ["gx-homepage-deals"],
    queryFn: ({ signal }) => getHomepageDeals(signal),
    enabled: discoverTab === "deals",
    staleTime: 5 * 60 * 1000,
    retry: false,
  });

  const gxFreeToPlay = useQuery({
    queryKey: ["gx-free-browse"],
    queryFn: ({ signal }) => getGXFreeToPlay(signal),
    retry: false,
    staleTime: 5 * 60 * 1000,
    enabled: discoverTab === "free",
  });

  const showingPersonalized = !!sessionId && personalized.data?.personalized === true;
  const recommendedGames = personalized.data?.games.length ? personalized.data.games : initialRecommendations;
  const recommendedLoading = !!sessionId ? personalized.isPending : loading;

  return (
    <>
      {/* ── 4. Discover — tabbed ── */}
      <section className="relative py-12 sm:py-16">
        <div className="absolute inset-0 mesh-gradient opacity-30 pointer-events-none" />
        <div className="max-w-[1400px] mx-auto px-4 relative">
          <FadeInSection>
            <SectionHeader
              title="Discover"
              href={discoverTab === "deals" ? "/search?tab=deals" : discoverTab === "free" ? "/search?tab=free" : "/search?sort=newest"}
              linkLabel={discoverTab === "deals" ? "See all deals" : discoverTab === "free" ? "See all free games" : "See all new releases"}
              icon={<Gamepad2 className="w-5 h-5" />}
              subtitle={discoverTab === 'new' ? 'Released in the last 90 days' : 'Find your next obsession'}
              gradient="linear-gradient(90deg, #06b6d4 0%, #3b82f6 25%, #8b5cf6 50%, #3b82f6 75%, #06b6d4 100%)"
            />
            <nav aria-label="Discovery collections" className="mb-4 flex flex-wrap gap-x-4 gap-y-2 text-sm font-medium">
              {[
                ["Explore games", "/explore"],
                ["Hidden indie gems", "/lists/hidden-indie-gems"],
                ["Co-op games", "/lists/best-co-op-games"],
                ["Multiplayer games", "/lists/best-multiplayer-experiences"],
              ].map(([label, href]) => (
                <a key={href} href={href} className="text-accent underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-accent">{label}</a>
              ))}
            </nav>
            <div className="flex items-center gap-2.5 mb-8 overflow-x-auto no-scrollbar pb-1">
              {DISCOVER_TABS.map((tab) => (
                <button
                  key={tab.value}
                  aria-pressed={discoverTab === tab.value}
                  onClick={() => setDiscoverTab(tab.value)}
                  className={cn(
                    "px-4 py-2 rounded-xl text-sm font-medium transition-all whitespace-nowrap flex items-center gap-2",
                    discoverTab === tab.value
                      ? "bg-accent text-accent-foreground shadow-sm shadow-accent/20"
                      : "bg-surface-2 text-secondary hover:text-foreground hover:bg-elevated border border-border"
                  )}
                >
                  <span>{tab.icon}</span>
                  {tab.label}
                </button>
              ))}
            </div>

            {discoverTab === "new" && (
              <>
                {initialNewReleases.length > 0 ? (
                  <HorizontalScroll>
                    {initialNewReleases.filter((game) => game.coverImage).map((game) => (
                      <GameCard
                        key={game.id}
                        game={game}
                        prefetch={false}
                        className={CARD_WIDTH}
                      />
                    ))}
                  </HorizontalScroll>
                ) : (
                  <p className="text-secondary text-sm py-8 text-center">No new releases found.</p>
                )}
              </>
            )}

            {discoverTab === "deals" && (
              <>
                {deals.isLoading ? (
                  <HorizontalScrollSkeleton count={6} />
                ) : deals.data && deals.data.length > 0 ? (
                  <HorizontalScroll>
                    {deals.data.map((deal) => (
                      <div
                        key={deal.id}
                        className={`${CARD_WIDTH} h-full`}
                      >
                        <GXDealCard deal={deal} />
                      </div>
                    ))}
                  </HorizontalScroll>
                ) : (
                  <p className="text-secondary text-sm py-8 text-center">{deals.isError ? "Deals are temporarily unavailable." : "No deals available right now."}</p>
                )}
              </>
            )}

            {discoverTab === "free" && (
              <>
                {gxFreeToPlay.isLoading ? (
                  <HorizontalScrollSkeleton count={6} />
                ) : gxFreeToPlay.data && gxFreeToPlay.data.length > 0 ? (
                  <HorizontalScroll>
                    {gxFreeToPlay.data.slice(0, 20).map((game) => {
                      const gameHref = game.gameSlug ? `/game/${game.gameSlug}` : null;
                      const artwork = (
                        <div className="relative aspect-[3/4] overflow-hidden">
                          {game.cover && (
                            <OrientedCardImage layout="portrait"
                              image={game.cover}
                              alt={game.title}
                              sizes="(max-width: 640px) 50vw, 20vw"
                              className="transition-transform duration-700 group-hover:scale-110"
                              priority={false}
                              fallbackClassName="bg-surface-2"
                            />
                          )}
                          <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent" />
                          <div className="absolute top-2.5 left-2.5">
                            <span className="text-[10px] font-bold text-white bg-pixel-green/80 backdrop-blur-md px-2 py-0.5 rounded-lg border border-white/10">
                              FREE
                            </span>
                          </div>
                        </div>
                      );

                      return (
                        <div
                          key={game.id}
                          className={`${CARD_WIDTH} h-full`}
                        >
                          <div className="flex flex-col h-full group rounded-2xl border border-border bg-surface overflow-hidden card-shimmer hover:border-pixel-green/30 transition-all duration-300">
                            {gameHref ? (
                              <Link href={gameHref} prefetch={false} className="block">
                                {artwork}
                              </Link>
                            ) : artwork}
                            <div className="p-3 flex-1 flex flex-col gap-1.5">
                              {gameHref ? (
                                <Link href={gameHref} prefetch={false}>
                                  <h3 className="text-sm font-semibold text-foreground leading-tight line-clamp-1 group-hover:text-pixel-green transition-colors">
                                    {game.title}
                                  </h3>
                                </Link>
                              ) : (
                                <h3 className="text-sm font-semibold text-foreground leading-tight line-clamp-1 group-hover:text-pixel-green transition-colors">
                                  {game.title}
                                </h3>
                              )}
                              <span className="text-[10px] text-tertiary font-medium truncate min-h-[16px]">
                                {game.genres.slice(0, 2).join(" · ") || "\u00A0"}
                              </span>
                              {game.url && (
                                <a
                                  href={game.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="mt-auto flex items-center justify-center gap-1.5 w-full px-3 py-2 rounded-xl text-xs font-bold transition-all duration-200 bg-pixel-green/15 text-pixel-green border border-pixel-green/20 hover:bg-pixel-green hover:text-black hover:border-pixel-green"
                                >
                                  <ExternalLink className="w-3 h-3" />
                                  Play Free
                                </a>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </HorizontalScroll>
                ) : (
                  <p className="text-secondary text-sm py-8 text-center">{gxFreeToPlay.isError ? "Free-to-play games are temporarily unavailable." : "No free games available."}</p>
                )}
              </>
            )}
          </FadeInSection>
        </div>
      </section>

      <div className="max-w-[1400px] mx-auto px-4">
        <hr className="border-0 h-px bg-gradient-to-r from-transparent via-border to-transparent" />
      </div>

      {/* ── 3. For You ── */}
      <section className="py-12 sm:py-16">
        <div className="max-w-[1400px] mx-auto px-4">
          <FadeInSection>
            {recommendedGames.length > 0 ? (
              <>
                <SectionHeader
                  title={showingPersonalized ? "Recommended For You" : recommendedLoading ? "Discover Games" : "You Might Enjoy"}
                  icon={<Gem className="w-5 h-5" />}
                  subtitle={showingPersonalized ? "Inspired by genres in your library" : personalized.isError && sessionId ? "Showing curated picks while library recommendations are unavailable" : "Curated picks across diverse genres"}
                  gradient="linear-gradient(90deg, #a855f7 0%, #6366f1 25%, #ec4899 50%, #a855f7 75%, #6366f1 100%)"
                />
                <HorizontalScroll>
                  {recommendedGames.filter((game) => game.coverImage).map((game) => (
                    <div key={game.id} className={`${CARD_WIDTH} h-full`}>
                      <div
                      >
                        <GameCard game={{ ...game, trendingReason: undefined }} prefetch={false} />
                      </div>
                    </div>
                  ))}
                </HorizontalScroll>
              </>
            ) : null}
          </FadeInSection>
        </div>
      </section>

      <div className="max-w-[1400px] mx-auto px-4">
        <hr className="border-0 h-px bg-gradient-to-r from-transparent via-border to-transparent" />
      </div>
    </>
  );
}
