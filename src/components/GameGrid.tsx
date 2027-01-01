"use client";

import type { RailCard } from "@/lib/ui/homepage-props";
import { Fragment, type ReactNode } from "react";
import GameCard from "./GameCard";
import { cn } from "@/lib/utils";

interface GameGridProps<T extends RailCard> {
  games: T[];
  columns?: 2 | 3 | 4 | 5;
  className?: string;
  describe?: (game: T) => string | undefined;
  prioritizeImages?: boolean;
  /** Fills the places left in the last row. */
  end?: ReactNode;
}

const colMap = {
  2: "grid-cols-2",
  3: "grid-cols-2 sm:grid-cols-3",
  4: "grid-cols-2 sm:grid-cols-3 md:grid-cols-4",
  5: "grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5",
};

export default function GameGrid<T extends RailCard>({
  games,
  columns = 4,
  className,
  describe,
  prioritizeImages = true,
  end,
}: GameGridProps<T>) {
  if (games.length === 0) {
    return (
      <div className="text-center py-12">
        <p className="text-secondary text-sm">No games found.</p>
      </div>
    );
  }

  return (
    <div className={cn("grid gap-4", colMap[columns], className)}>
      {games.map((game, i) => {
        const description = describe?.(game);
        const card = <GameCard game={game} className={description ? "flex-1" : undefined} priority={prioritizeImages && i < columns} />;
        return description ? (
          <div key={game.id} className="flex min-w-0 flex-col">
            {card}
            <p className="mt-2 text-xs text-secondary">{description}</p>
          </div>
        ) : <Fragment key={game.id}>{card}</Fragment>;
      })}
      {end}
    </div>
  );
}
