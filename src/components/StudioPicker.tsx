import { useEffect, useRef, useState } from "react";
import type { Game } from "@/lib/types";
import { companyKey, validChartFilters } from "@/lib/utils/chart-filters.mjs";

type Credit = "developer" | "publisher";
type CreditGame = Pick<Game, Credit | "title">;

// Use the exact credit bound to the chart. Splitting a publisher name or
// deriving a developer slug could lead to a different company's catalogue.
export function chartCredits(games: CreditGame[], role: Credit) {
  const credits = new Map<string, { name: string; sample: string }>();
  for (const game of games) {
    const name = game[role]?.trim();
    if (!name || /^(?:unknown|n\/a|tba|-)$/i.test(name) || !validChartFilters({ [role]: name })) continue;
    const key = companyKey(name);
    if (!credits.has(key)) credits.set(key, { name, sample: game.title });
  }
  return Array.from(credits.values()).sort((a, b) => a.name.localeCompare(b.name, "en"));
}

export default function StudioPicker({ games, select }: {
  games: CreditGame[];
  select: (role: Credit, name: string) => void;
}) {
  const panel = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    // Client-fetched charts can arrive after the browser's fragment lookup.
    if (window.location.hash === "#studios" && panel.current) {
      panel.current.open = true;
      panel.current.scrollIntoView({ block: "nearest", behavior: "instant" });
    }
  }, []);
  const [role, setRole] = useState<Credit>("developer");
  const [term, setTerm] = useState("");
  const choices = chartCredits(games, role).filter(item => companyKey(item.name).includes(companyKey(term)));
  return (
    <details ref={panel} id="studios" className="scroll-mt-24 rounded-xl border border-border bg-surface px-4">
      <summary className="cursor-pointer py-3 text-sm font-semibold text-foreground">Studios &amp; publishers on this page</summary>
      <div className="space-y-3 pb-4">
        <p className="text-xs leading-relaxed text-secondary">Choose a credit to filter this chart. Other filters stay in place.</p>
        <div className="flex flex-wrap gap-2">
          {(["developer", "publisher"] as const).map(value => (
            <button key={value} type="button" aria-pressed={role === value} onClick={() => setRole(value)}
              className="min-h-11 rounded-lg px-3 text-sm text-secondary aria-pressed:bg-accent/10 aria-pressed:text-accent">
              {value === "developer" ? "Developers" : "Publishers"}
            </button>
          ))}
          <input type="search" aria-label="Filter credits on this page" placeholder="Find a name on this page"
            value={term} maxLength={120} onChange={event => setTerm(event.target.value)}
            className="min-h-11 min-w-0 flex-auto rounded-xl border border-border bg-background px-3 text-sm" />
        </div>
        <div className="grid max-h-72 gap-2 overflow-y-auto p-1 sm:grid-cols-2 xl:grid-cols-3">
          {choices.map(({ name, sample }) => (
            <button type="button" key={name} onClick={() => select(role, name)}
              className="min-w-0 rounded-lg border border-border px-3 py-2 text-left text-sm hover:border-accent motion-safe:transition-colors">
              <span className="block truncate font-medium text-foreground">{name}</span>
              <span className="block truncate text-xs text-secondary">{sample}</span>
            </button>
          ))}
          {!choices.length && <p role="status" className="text-sm text-secondary">No matching credits on this page.</p>}
        </div>
      </div>
    </details>
  );
}
