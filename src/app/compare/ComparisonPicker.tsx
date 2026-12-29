"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { usesCatalogueDocuments } from "@/lib/catalogue-navigation";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeftRight, Gamepad2, Search, X } from "lucide-react";
import { searchGames } from "@/lib/api";
import type { Game } from "@/lib/types";
import { cn } from "@/lib/utils";
import SafeImage from "@/components/ui/SafeImage";

function GameSearchInput({ value, selectedTitle, onSelect, placeholder, inputId, inputName, busy, other }: {
  value: string;
  busy: boolean;
  other: string;
  selectedTitle?: string;
  onSelect: (slug: string) => void;
  placeholder: string;
  inputId: string;
  inputName: string;
}) {
  const [query, setQuery] = useState(value);
  const [open, setOpen] = useState(false);
  const [debouncedQuery, setDebouncedQuery] = useState(value);
  const [position, setActive] = useState<number | "last">(-1);
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query), 250);
    return () => clearTimeout(timer);
  }, [query]);

  // Detach immediately on edits and dismissal, even during the debounce.
  // Steam Reviews requests the same public first page.
  const term = debouncedQuery.trim();
  const settled = query.trim() === term;
  const suggest = open && settled && term.length >= 2;
  const { data: results, isFetching, isError, refetch } = useQuery({
    queryKey: ["gameSuggestions", suggest ? term : null],
    queryFn: ({ signal }) => searchGames({ query: term, page: 1 }, signal),
    retry: false,
    enabled: suggest,
    staleTime: 30_000,
  });
  // Preserve relevance for partial matches, but prefer the title the player typed
  // over a more popular sequel. Keep the shared query cache in its original order.
  const exactTitle = (game: Game) => Number(game.title.trim().toLowerCase() === query.trim().toLowerCase());
  const suggestions = suggest ? results?.items.filter(game => game.slug !== other && !game.isPreview).sort((a, b) => exactTitle(b) - exactTitle(a)).slice(0, 6) ?? [] : [];
  const active = position === "last" ? suggestions.length - 1 : position;
  const activeOptionId = open && suggestions[active] ? `${inputId}-option-${active}` : undefined;
  useEffect(() => {
    if (activeOptionId) document.getElementById(activeOptionId)?.scrollIntoView({ block: 'nearest' });
  }, [activeOptionId]);
  const choose = (game: Game) => { onSelect(game.slug); setQuery(game.title); setOpen(false); setActive(-1); };

  return (
    <div className="relative min-w-0" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      <Search aria-hidden="true" className="absolute left-3 top-3.5 size-4 text-secondary pointer-events-none" />
      <input
        id={inputId}
        name={inputName}
        type="text"
        maxLength={100}
        readOnly={busy}
        value={open ? query : selectedTitle ?? ""}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onFocus={e => { e.target.select(); setQuery(selectedTitle ?? ""); setActive(-1); }}
        role="combobox"
        aria-autocomplete="list"
        aria-controls={open && suggestions.length ? `${inputId}-options` : undefined}
        aria-busy={isFetching}
        aria-expanded={open && suggestions.length > 0}
        aria-activedescendant={activeOptionId}
        autoComplete="off"
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || busy) return;
          if (event.key === 'Escape') { setOpen(false); setActive(-1); }
          if (!open && settled && term.length >= 2 && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault();
            setOpen(true);
            setActive(event.key === 'ArrowDown' ? 0 : "last");
            return;
          }
          if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && suggestions.length) {
            event.preventDefault(); setOpen(true);
            const forward = event.key === 'ArrowDown';
            const step = forward ? 1 : -1;
            setActive(active < 0 || active >= suggestions.length
              ? (forward ? 0 : suggestions.length - 1)
              : (active + step + suggestions.length) % suggestions.length);
          }
          if (event.key === 'Enter' && open && active >= 0 && suggestions[active]) { event.preventDefault(); choose(suggestions[active]); }
        }}
        placeholder={placeholder}
        aria-label={placeholder}
        className={cn("w-full min-h-11 text-ellipsis pl-9 pr-2 text-base sm:text-sm rounded-xl bg-surface border border-border text-foreground placeholder:text-tertiary focus:outline-none focus:border-accent/50 focus:ring-2 focus:ring-accent transition-colors", value && "pr-12")}
      />
      {value && (
        <button type="button" aria-label={inputName === 'firstGame' ? 'Remove first game' : 'Remove second game'}
          disabled={busy} onClick={() => { setOpen(false); onSelect(''); }}
          className="absolute right-0 top-0 grid size-11 place-items-center rounded-xl text-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-accent">
          <X aria-hidden="true" className="size-4" />
        </button>
      )}
      {open && query.trim().length >= 2 && (!settled || isFetching) && <p role="status" className="mt-2 text-xs text-secondary">Searching games…</p>}
      {suggest && isError && <p role="alert" className="mt-2 text-sm text-secondary">Search could not be loaded. <button onClick={() => refetch()} className="underline">Try again</button></p>}
      {suggest && !isFetching && !isError && results && !suggestions.length && <p role="status" className="mt-2 text-sm text-secondary">{results.items.some(game => game.slug === other) ? "Already selected. Choose a different game." : "No matching games. Try another title."}</p>}
      {open && suggestions.length > 0 && (
        <div id={`${inputId}-options`} role="listbox" aria-label={placeholder} className="relative sm:absolute sm:top-full mt-1 left-0 right-0 z-40 max-h-60 overflow-auto rounded-xl bg-surface border border-border shadow-2xl">
          {suggestions.map((g, index) => (
            <button
              key={g.id}
              type="button"
              role="option"
              id={`${inputId}-option-${index}`}
              aria-selected={active === index}
              disabled={busy}
              tabIndex={-1}
              onMouseDown={event => event.preventDefault()}
              onClick={() => choose(g)}
              className={cn('flex items-center gap-3 w-full px-3 py-2.5 text-left hover:bg-surface-2 transition-colors', active === index && 'bg-elevated')}
            >
              <div className="relative w-8 h-11 rounded-lg overflow-hidden shrink-0 bg-surface-2">
                {g.coverImage ? (
                  <SafeImage src={g.coverImage} alt="" fill sizes="32px" className="object-cover" />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-tertiary"><Gamepad2 className="w-3.5 h-3.5" /></div>
                )}
              </div>
              <div className="min-w-0">
                <p className="text-sm font-medium text-foreground [overflow-wrap:anywhere]">{g.title}</p>
                <p className="text-xs text-secondary">{[g.releaseDate?.slice(0, 4), g.developer].filter(Boolean).join(" · ")}</p>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function ComparisonPicker({ g1, g2, first, second, failed }: {
  g1: string; g2: string; first?: string; second?: string; failed: boolean;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();

  const focusAfterChange = useRef<string | null>(null);
  useEffect(() => {
    if (busy || !focusAfterChange.current) return;
    document.getElementById(focusAfterChange.current)?.focus({ preventScroll: true });
    focusAfterChange.current = null;
  }, [busy, g1, g2]);

  function update(next1: string, next2: string) {
    if (busy) return;
    focusAfterChange.current = !next1 ? "compare-first-game" : !next2 ? "compare-second-game" : "compare-swap";
    const params = new URLSearchParams();
    if (next1) params.set("g1", next1);
    if (next2) params.set("g2", next2);
    const href = params.size ? `/compare?${params}` : "/compare";
    if (usesCatalogueDocuments()) {
      window.location.replace(href);
      return;
    }
    start(() => router.replace(href, { scroll: false }));
  }

  return (
    <div aria-busy={busy}>
      <div className="grid items-start gap-2 sm:grid-cols-[1fr_auto_1fr] sm:gap-4">
        <GameSearchInput key={`first-${g1}`} value={g1} other={g2} busy={busy} selectedTitle={first}
          onSelect={slug => update(slug, g2)} placeholder="Search first game..." inputId="compare-first-game" inputName="firstGame" />
        <GameSearchInput key={`second-${g2}`} value={g2} other={g1} busy={busy} selectedTitle={second}
          onSelect={slug => update(g1, slug)} placeholder="Search second game..." inputId="compare-second-game" inputName="secondGame" />
        {g1 && g2 ? (
          <button id="compare-swap" type="button" disabled={busy} onClick={() => update(g2, g1)}
            className="row-start-3 mx-auto flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-xl border border-control-border px-3 text-sm font-medium hover:bg-elevated focus-visible:ring-2 focus-visible:ring-accent sm:row-start-1 sm:col-start-2">
            <ArrowLeftRight aria-hidden="true" className="size-4" /> Swap games
          </button>
        ) : <span aria-hidden="true" className="hidden sm:block sm:row-start-1 sm:col-start-2" />}
      </div>
      {busy && <p role="status" className="pt-2 text-sm text-secondary">Updating comparison…</p>}
      {failed && !busy && <p role="alert" className="mt-4 text-center text-sm">
        Comparison could not be loaded. <button className="min-h-11 text-accent underline" onClick={() => usesCatalogueDocuments() ? window.location.reload() : start(() => router.refresh())}>Try again</button>
      </p>}
    </div>
  );
}
