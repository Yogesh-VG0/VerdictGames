"use client";

import { useId, useState } from "react";

type RankingGame = {
  slug: string;
  title: string;
  score: number;
  reviewCount: number;
};

export default function HomepageRankingTable({ games }: { games: RankingGame[] }) {
  const [minimum, setMinimum] = useState(0);
  const [order, setOrder] = useState("rank");
  const minimumId = useId();
  const orderId = useId();
  const ranked = games.map((game, index) => ({ ...game, rank: index + 1 }))
    .filter(game => game.reviewCount >= minimum);
  if (order === "score") ranked.sort((a, b) => b.score - a.score || a.rank - b.rank);
  if (order === "reviews") ranked.sort((a, b) => b.reviewCount - a.reviewCount || a.rank - b.rank);

  return (
    <details className="mt-4 rounded-xl border border-border bg-surface px-3 sm:px-4">
      <summary className="cursor-pointer py-3 text-sm font-semibold text-foreground focus-visible:outline-2 focus-visible:outline-accent">
        View ranking table
      </summary>
      <div className="mb-2 inline-flex flex-wrap items-center gap-2 text-sm text-secondary">
        <label htmlFor={minimumId}>Minimum reviews</label>
        <select id={minimumId} value={minimum} onChange={event => setMinimum(Number(event.target.value))}
          className="min-h-9 rounded-lg border border-control-border bg-surface-2 px-2 text-foreground focus-visible:outline-2 focus-visible:outline-accent">
          <option value={0}>Any</option>
          <option value={100}>100</option>
          <option value={1000}>1,000</option>
          <option value={10000}>10,000</option>
        </select>
        <label htmlFor={orderId}>Sort this collection</label>
        <select id={orderId} value={order} onChange={event => setOrder(event.target.value)}
          className="min-h-9 max-w-full rounded-lg border border-control-border bg-surface-2 px-2 text-foreground focus-visible:outline-2 focus-visible:outline-accent">
          <option value="rank">Homepage rank</option>
          <option value="score">Highest Verdict score</option>
          <option value="reviews">Most reviewed</option>
        </select>
      </div>
      <p role="status" className="mb-2 text-xs text-secondary">{ranked.length} of {games.length} games in this collection. Rank shows the original homepage position.</p>
      {ranked.length > 0 && (
        <table className="w-full table-fixed border-collapse text-sm tabular-nums">
          <caption className="sr-only">Highest Verdict score homepage collection</caption>
          <thead className="text-xs text-secondary">
            <tr>
              <th scope="col" className="w-10 py-2 pr-2 text-left">Rank</th>
              <th scope="col" className="py-2 text-left">Game</th>
              <th scope="col" className="w-14 py-2 pl-2 text-right">Verdict</th>
              <th scope="col" className="w-[4.75rem] py-2 pl-2 text-right">Reviews</th>
            </tr>
          </thead>
          <tbody>
            {ranked.map(game => (
              <tr key={game.slug} className="border-t border-border">
                <td className="py-2 pr-2 text-secondary">{game.rank}</td>
                <th scope="row" className="py-2 text-left font-medium">
                  <a className="break-words hover:underline focus-visible:outline-2 focus-visible:outline-accent"
                    href={`/game/${encodeURIComponent(game.slug)}`}>{game.title}</a>
                </th>
                <td className="py-2 pl-2 text-right">{game.score}</td>
                <td className="py-2 pl-2 text-right text-secondary">{game.reviewCount.toLocaleString("en-US")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </details>
  );
}
