import type { BrowseCard } from '@/lib/ui/homepage-props';
import { OrientedCardImage } from './CatalogueCardArtwork';

export function exactTitlesFirst<T extends Pick<BrowseCard, 'title' | 'slug'>>(games: readonly T[], query: string) {
  const term = query.trim().normalize('NFKC').toLowerCase();
  const exact = (game: T) => Number(game.title.trim().normalize('NFKC').toLowerCase() === term || game.slug === term);
  return [...games].sort((a, b) => exact(b) - exact(a));
}

export function GameSuggestion({ game }: { game: BrowseCard }) {
  const year = game.releaseTiming?.precision === 'tba' || !game.releaseTiming && game.releaseDateTba
    ? 'TBA' : (game.releaseTiming?.value ?? game.releaseDate)?.match(/^\d{4}/)?.[0];
  return (
    <>
      <span className="relative w-10 catalogue-poster-frame shrink-0 overflow-hidden rounded-md">
        <OrientedCardImage layout="portrait" image={game.coverImage ?? null} title={game.title} sizes="40px" />
      </span>
      <span className="grid min-w-0 gap-0.5 text-left">
        <span className="text-sm font-semibold text-foreground [overflow-wrap:anywhere]">{game.title}</span>
        <span className="truncate text-xs text-secondary">{[year, game.developer].filter(Boolean).join(' · ')}</span>
        {game.platforms?.length > 0 && <span className="line-clamp-2 text-xs text-secondary">{game.platforms.join(', ')}</span>}
      </span>
    </>
  );
}
