import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { withCachedHomeRender } from "@/lib/services/homepage-budget";
import { requireCompleteHome, verifiedVercelHome } from "@/lib/services/homepage-isr";
import { CalendarDays, ChevronRight, Flame, Scale, Trophy } from "lucide-react";
import HeroCarousel from "@/components/HeroCarousel";
import FadeInSection from "@/components/FadeInSection";
import GameCard from "@/components/GameCard";
import { toHomepageCard, toSpotlightGame } from "@/lib/ui/homepage-props";
import HorizontalScroll from "@/components/HorizontalScroll";
import HomepageMostAnticipatedSection from "@/components/HomepageMostAnticipatedSection";
import SectionHeader from "@/components/SectionHeader";
import HomepageClientSections from "@/components/HomepageClientSections";
import HomepageNewsSection from "@/components/HomepageNewsSection";
import GradientText from "@/components/ui/GradientText";
import { getHomepagePopularityForDisplay } from "@/lib/services/homepage-popularity";
import {
  HOMEPAGE_REVALIDATE_SECONDS,
  loadHomepageDataWithStatus,
  loadHomepageMostAnticipatedWithStatus,
} from "@/lib/services/homepage";
import { HOME_DESCRIPTION, HOME_TITLE, serializeJsonLd, SITE_NAME, SITE_URL } from "@/lib/seo";

const CARD_WIDTH = "shrink-0 w-44 sm:w-52 md:w-56 lg:w-60";
export const revalidate = 300;
export const maxDuration = 30;

if (HOMEPAGE_REVALIDATE_SECONDS !== revalidate) {
  throw new Error("Homepage page revalidate must stay aligned with the shared homepage loader contract.");
}

export const metadata: Metadata = {
  title: { absolute: HOME_TITLE },
  alternates: {
    canonical: "/",
  },
};

const websiteUrl = new URL("/", SITE_URL).href;
const websiteJsonLd = serializeJsonLd({
  "@context": "https://schema.org",
  "@type": "WebSite",
  "@id": `${websiteUrl}#website`,
  name: SITE_NAME,
  alternateName: ["verdict.games", "VerdictGames"],
  url: websiteUrl,
  description: HOME_DESCRIPTION,
});

function RailHeading({ title, subtitle, gradient, icon, links }: {
  title: string;
  subtitle: string;
  gradient: string;
  icon: React.ReactNode;
  links: [string, string][];
}) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-x-5 gap-y-1 sm:mb-6">
      <SectionHeader {...{ title, subtitle, gradient, icon }} className="mb-0 sm:mb-0" />
      <nav aria-label={title} className="flex flex-wrap items-center gap-x-4">
        {links.map(([label, href]) => (
          <Link key={href} href={href} prefetch={false}
            className="inline-flex min-h-11 items-center gap-1 text-xs font-semibold text-accent hover:text-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            {label}<ChevronRight size={14} aria-hidden="true" />
          </Link>
        ))}
      </nav>
    </div>
  );
}

export default async function HomePage() {
  // Proxy admission runs before every Vercel cache hit, including stale HTML.
  const regenerate = verifiedVercelHome();
  if (!regenerate) await connection();
  const [homepageResult, anticipatedResult] = await withCachedHomeRender(() => Promise.all([
    loadHomepageDataWithStatus(),
    loadHomepageMostAnticipatedWithStatus(),
  ]));
  const { data: homepage } = homepageResult;
  if (regenerate) requireCompleteHome(homepageResult, anticipatedResult);
  const mostAnticipatedGames = anticipatedResult.data;
  const degraded = homepageResult.degraded;
  const featured = homepage.hero;
  const { items: trendingGames } = getHomepagePopularityForDisplay(homepage.trending);
  const hasTrendingGames = trendingGames.length > 0;
  const hasMostAnticipatedGames = mostAnticipatedGames.length > 0;
  // Keep the evidence-weighted rail order. The numerical chart is a separate collection.
  const topRatedGames = homepage.topRated.filter(game => game.coverImage).slice(0, 20);
  const anticipatedSlugs = new Set(mostAnticipatedGames.map(game => game.slug));
  const hasTopRatedGames = topRatedGames.length > 0;

  return (
    <div className="space-y-0">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: websiteJsonLd }} />
      {degraded && (
        <p role="status" className="max-w-[1400px] mx-auto px-4 py-4 text-sm text-secondary">
          Some game collections are temporarily unavailable. You can still <a className="text-accent underline underline-offset-4" href="/search">browse available games</a> or try again shortly.
        </p>
      )}
      {/* ── 1. Hero Carousel ── */}
      <section className="relative">
        <div className="absolute inset-0 hero-spotlight pointer-events-none" />
        {featured.length > 0 ? <HeroCarousel games={featured.map(toSpotlightGame)} interval={7000} /> : null}
      </section>
      <nav aria-label="Catalogue shortcuts" className="mx-auto grid grid-cols-2 sm:flex max-w-[1400px] sm:flex-wrap gap-2 px-4 pt-4">
        {([{ href: '/calendar', label: 'Release calendar', Icon: CalendarDays }, { href: '/compare', label: 'Compare games', Icon: Scale }]).map(({ href, label, Icon }) => (
          <a key={href} href={href} className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full border border-control-border px-1 text-xs min-[380px]:text-sm sm:px-3 text-secondary hover:border-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            <Icon size={16} aria-hidden="true" /> {label}
          </a>
        ))}
      </nav>

      {/* ── 2. Trending Now ── */}
      {hasTrendingGames || !degraded ? (
        <>
          <section className="relative py-8 sm:py-10">
            <div className="absolute inset-0 mesh-gradient opacity-50 pointer-events-none" />
            <div className="max-w-[1400px] mx-auto px-4 relative">
              <FadeInSection>
                <RailHeading
                  title="Popular & Trending"
                  links={[
                    ["Most played", "/explore?sort=trending&activity=popular"],
                    ["Trending up", "/explore?sort=trending"],
                  ]}
                  icon={<Flame className="w-5 h-5" />}
                  subtitle={hasTrendingGames
                    ? "Steam activity, daily growth and established favorites."
                    : "No games currently have enough activity or popularity evidence for this collection."}
                  gradient="linear-gradient(90deg, #f97316 0%, #ef4444 25%, #f97316 50%, #eab308 75%, #f97316 100%)"
                />
                {hasTrendingGames && <HorizontalScroll>
                  {trendingGames.map((game) => (
                    <div key={game.id} className={CARD_WIDTH}>
                      <GameCard game={toHomepageCard(game,true)} priority={false} className="h-full" />
                    </div>
                  ))}
                </HorizontalScroll>}
              </FadeInSection>
            </div>
          </section>

          <div className="max-w-[1400px] mx-auto px-4">
            <hr className="border-0 h-px bg-gradient-to-r from-transparent via-border to-transparent" />
          </div>
        </>
      ) : null}

      {hasMostAnticipatedGames ? (
        <>
          <HomepageMostAnticipatedSection games={mostAnticipatedGames} />

          <div className="max-w-[1400px] mx-auto px-4">
            <hr className="border-0 h-px bg-gradient-to-r from-transparent via-border to-transparent" />
          </div>
        </>
      ) : null}

      {hasTopRatedGames ? (
        <>
          {/* ── 5. Top Rated ── */}
          <section className="relative py-8 sm:py-10">
            <div className="absolute inset-0 mesh-gradient opacity-30 pointer-events-none" />
            <div className="max-w-[1400px] mx-auto px-4 relative">
              <FadeInSection>
                <RailHeading
                  title="Verdict Picks"
                  subtitle="Highly rated games across genres, balancing review evidence, recency and activity."
                  links={[
                    ["More picks", "/explore?sort=top-rated"],
                    ["Highest Rated", "/explore?sort=highest-rated"],
                  ]}
                  icon={<Trophy className="w-5 h-5" />}
                  gradient="linear-gradient(90deg, #facc15 0%, #f97316 25%, #eab308 50%, #22c55e 75%, #facc15 100%)"
                />
                <HorizontalScroll>
                  {topRatedGames.map((game) => (
                    <div key={game.id} className={CARD_WIDTH}>
                      <GameCard game={toHomepageCard(game)} priority={false} className="h-full" />
                    </div>
                  ))}
                </HorizontalScroll>
              </FadeInSection>
            </div>
          </section>

          <div className="max-w-[1400px] mx-auto px-4">
            <hr className="border-0 h-px bg-gradient-to-r from-transparent via-border to-transparent" />
          </div>
        </>
      ) : null}

      <HomepageClientSections
        shownGameSlugs={[...new Set([
          ...[...featured, ...trendingGames, ...topRatedGames, ...homepage.newReleases].map(game => game.slug),
          ...mostAnticipatedGames.map(game => game.slug),
        ])].join(",")}
        initialRecommendations={homepage.recommendations.filter(game => !anticipatedSlugs.has(game.slug)).map(game => toHomepageCard(game))}
        initialNewReleases={homepage.newReleases.map(game => toHomepageCard(game))}
      />

      {/* ── 6. Gaming News ── */}
      <HomepageNewsSection />

      {/* ── Data Sources Banner ── */}
      <section className="border-t border-b border-border bg-surface/30">
        <div className="max-w-[1400px] mx-auto px-4 py-10">
          <FadeInSection>
            <div className="text-center space-y-4">
              <h2 className="text-balance text-xl sm:text-2xl font-bold">
                <GradientText text="Multi-Source" gradient="linear-gradient(90deg, #a855f7 0%, #06b6d4 50%, #22c55e 100%)" className="font-bold" />{" "}
                <span className="text-foreground">Game Intelligence</span>
              </h2>
              <p className="text-sm text-secondary max-w-2xl mx-auto">
                Sources vary by game.
              </p>
              <div className="mx-auto grid max-w-5xl grid-cols-2 gap-x-3 gap-y-5 pt-3 sm:grid-cols-3 lg:grid-cols-6">
                {[
                  { name: "RAWG", desc: "Metadata & Images", color: "text-foreground" },
                  { name: "Steam", desc: "Reviews & Players", color: "text-pixel-cyan" },
                  { name: "IGDB", desc: "Ratings & Artwork", color: "text-accent" },
                  { name: "CheapShark", desc: "Deals & Prices", color: "text-pixel-green" },
                  { name: "Wikipedia", desc: "Descriptions", color: "text-pixel-orange" },
                  { name: "GX Corner", desc: "Games & News", color: "text-accent" },
                ].map((src) => (
                  <div key={src.name} className="text-center">
                    <p className={`text-sm sm:text-base font-bold ${src.color}`}>{src.name}</p>
                    <p className="text-xs text-secondary">{src.desc}</p>
                  </div>
                ))}
              </div>
            </div>
          </FadeInSection>
        </div>
      </section>
    </div>
  );
}
