"use client";

import type { RailCard } from "@/lib/ui/homepage-props";
import GameCard from "./GameCard";
import HorizontalScroll from "./HorizontalScroll";

const CARD_WIDTH = "shrink-0 w-44 sm:w-52 md:w-56 lg:w-60";

// One Flight boundary for the whole rail. The initial HTML still contains every link.
export default function HomeCardRail({ games }: { games: RailCard[] }) {
  return (
    <HorizontalScroll>
      {games.map(game => (
        <div key={game.id} className={CARD_WIDTH}>
          <GameCard belowHero game={game} priority={false} className="h-full" />
        </div>
      ))}
    </HorizontalScroll>
  );
}
