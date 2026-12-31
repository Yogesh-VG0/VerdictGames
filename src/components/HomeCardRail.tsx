"use client";

import type { RailCard } from "@/lib/ui/homepage-props";
import GameCard from "./GameCard";
import HorizontalScroll from "./HorizontalScroll";

const CARD_WIDTH = "shrink-0 w-44 sm:w-52 md:w-56 lg:w-[calc((100%-3rem)/4)] min-[1440px]:w-[calc((100%-5rem)/6)]";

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
