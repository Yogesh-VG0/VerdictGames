import type { Metadata } from 'next';
import GameCard from '@/components/GameCard';
import { loadHomepageDataWithStatus } from '@/lib/services/homepage';
import { toHomepageCard } from '@/lib/ui/homepage-props';
import { getHomepagePopularityForDisplay } from '@/lib/services/homepage-popularity';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Popular & Trending Games',
  alternates: { canonical: '/trending' },
};

const sections = [
  { reason: 'Trending Up', description: 'Recent Steam player observations show qualifying growth.' },
  { reason: 'Popular Now', description: 'Large recent Steam player counts, ordered by observed players.' },
  { reason: 'Past Momentum', description: 'Earlier qualifying player growth that has aged out of Trending Up.' },
  { reason: 'Established Popularity', description: 'Games with substantial Steam review history.' },
  { reason: "Editor's Pick", description: 'Editorial selections.' },
] as const;

export default async function TrendingPage() {
  const { data, degraded } = await loadHomepageDataWithStatus();
  const games = getHomepagePopularityForDisplay(data.trending);

  return <div className="mx-auto max-w-[1400px] space-y-9 px-4 py-8 sm:px-6">
    <h1 className="text-3xl font-bold text-foreground">Popular &amp; Trending</h1>
    {degraded && <p role="status" className="text-sm text-secondary">Some player evidence is temporarily unavailable.</p>}
    {sections.map(({ reason, description }) => {
      const entries = games.filter(game => game.trendingReason === reason);
      if (!entries.length && reason !== 'Trending Up') return null;
      return <section key={reason} className="space-y-3">
        <div>
          <h2 className="text-lg font-semibold">{reason}</h2>
          <p className="text-sm text-secondary">{description}</p>
        </div>
        {entries.length ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {entries.map(game => <GameCard key={game.id} game={toHomepageCard(game)} />)}
        </div> : <p className="text-sm text-secondary">No games currently qualify for Trending Up.</p>}
      </section>;
    })}
  </div>;
}
