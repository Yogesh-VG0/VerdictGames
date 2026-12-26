"use client";

import DiscoverySidebar from "@/components/DiscoverySidebar";
import SortDropdown from "@/components/ui/SortDropdown";

import { dealSortOptions, orderDeals, type DealsSortMode as SortMode } from "@/lib/utils/deal-order";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { Tag } from "lucide-react";
import { getGXDeals } from "@/lib/api";
import GXDealCard from "@/components/GXDealCard";
import GXPageNav from "@/components/GXPageNav";
import { GameGridSkeleton } from "@/components/ui/Skeleton";


export default function DealsPage() {
  const [selectedGenre, setSelectedGenre] = useState("All");
  const [selectedStore, setSelectedStore] = useState("All");
  const [sortMode, setSortMode] = useState<SortMode>("discount");

  const current = { genre: selectedGenre, store: selectedStore, sort: sortMode };
  const [draft, setDraft] = useState<typeof current | null>(null);
  const selection = draft ?? current;

  const { data: deals, isLoading, isError, refetch } = useQuery({
    queryKey: ["gx-deals-browse"],
    queryFn: ({ signal }) => getGXDeals(signal),
    retry: false,
    staleTime: 5 * 60 * 1000,
  });

  // Extract unique genres and stores from data
  const genres = useMemo(() => {
    if (!deals) return [];
    const set = new Set<string>();
    deals.forEach((d) => d.genres.forEach((g) => set.add(g)));
    return Array.from(set).sort();
  }, [deals]);

  const stores = useMemo(() => {
    if (!deals) return [];
    const set = new Set<string>();
    deals.forEach((d) => { if (d.storeName) set.add(d.storeName); });
    return Array.from(set).sort();
  }, [deals]);

  // Filter and sort
  const filtered = useMemo(() => {
    if (!deals) return [];
    let result = [...deals];

    if (selectedGenre !== "All") {
      result = result.filter((d) => d.genres.includes(selectedGenre));
    }
    if (selectedStore !== "All") {
      result = result.filter((d) => d.storeName === selectedStore);
    }

    return orderDeals(result, sortMode);
  }, [deals, selectedGenre, selectedStore, sortMode]);
  const listingSorts = dealSortOptions(filtered);
  const activeListingSort = listingSorts.find(option => option.value === sortMode) ?? listingSorts[0];

  return (
    <div className="max-w-[1400px] mx-auto px-4 sm:px-6 py-3 sm:py-6 space-y-4 overflow-x-clip page-enter">
      {/* Quick Nav */}
      <GXPageNav />

      {/* Header */}
      <div>
        <h1 className="text-2xl sm:text-3xl font-bold text-foreground flex items-center gap-3">
          <Tag className="w-7 h-7 text-pixel-green" />
          <span className="bg-gradient-to-r from-pixel-green via-emerald-400 to-teal-400 bg-clip-text text-transparent">
            Game Deals
          </span>
        </h1>
        <p className="text-sm text-secondary mt-1">
          US offers from GX Corner. Check final prices and availability at the store.
        </p>
      </div>

      <div className="discovery-layout">
        <DiscoverySidebar label="Deal filters" count={Number(selectedStore !== "All") + Number(selectedGenre !== "All")}
          draft={{ begin: () => setDraft(current), cancel: () => setDraft(null), apply: () => {
            if (!draft) return;
            setSelectedStore(draft.store);
            setSelectedGenre(draft.genre);
            setSortMode(draft.sort);
            setDraft(null);
          } }}
          onClear={() => setDraft({ genre: 'All', store: 'All', sort: listingSorts[0].value })}
          summary={[selectedStore,selectedGenre].filter(value => value !== "All").join(" · ") || activeListingSort.label}>
          <div className="grid gap-2">
            <label htmlFor="deals-page-sort" className="text-sm text-secondary">Sort deals</label>
            <SortDropdown id="deals-page-sort" name="sort" selected={draft && listingSorts.some(option => option.value === draft.sort) ? draft.sort : activeListingSort.value}
              onChange={value => draft ? setDraft({ ...draft, sort: value }) : setSortMode(value)} options={listingSorts} />
          </div>
          {stores.length > 1 && <div className="grid gap-2">
            <label htmlFor="deals-store" className="text-sm text-secondary">Store</label>
            <SortDropdown id="deals-store" selected={selection.store}
              onChange={value => draft ? setDraft({ ...draft, store: value }) : setSelectedStore(value)}
              options={[{ value: "All", label: "All Stores" }, ...stores.map(value => ({ label: value, value }))]} />
          </div>}
          {genres.length > 1 && <div className="grid gap-2">
            <label htmlFor="deals-genre" className="text-sm text-secondary">Genre</label>
            <SortDropdown id="deals-genre" selected={selection.genre}
              onChange={value => draft ? setDraft({ ...draft, genre: value }) : setSelectedGenre(value)}
              options={[{ value: "All", label: "All Genres" }, ...genres.map(value => ({ label: value, value }))]} />
          </div>}
          {(selectedGenre !== "All" || selectedStore !== "All") && <button className="hidden min-h-11 text-sm text-accent underline lg:block"
            onClick={() => { setSelectedGenre("All"); setSelectedStore("All"); }}>Reset filters</button>}
        </DiscoverySidebar>
        <div className="min-w-0 space-y-4">
          <p role="status" className="text-sm text-secondary">
            {isLoading ? "Loading deals…" : isError ? "Count unavailable" : `${filtered.length} listing${filtered.length !== 1 ? "s" : ""} found`}
          </p>

      {isLoading ? (
        <GameGridSkeleton count={10} columns={5} />
      ) : filtered.length === 0 ? (
        <div className="py-16 text-center">
          <Tag className="w-12 h-12 text-tertiary mx-auto mb-3" />
          {isError ? <button type="button" onClick={() => void refetch()}>Deals are temporarily unavailable. Try again</button> : <p className="text-secondary">No deals match your filters.</p>}
          <button
            onClick={() => { setSelectedGenre("All"); setSelectedStore("All"); }}
            className="mt-3 text-xs text-accent hover:underline"
          >
            Clear filters
          </button>
        </div>
      ) : (
        <div className="discovery-grid grid grid-cols-2 gap-3 sm:gap-4">
          {filtered.map((deal, i) => (
            <motion.div
              key={deal.id}
              initial={false}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: Math.min(i * 0.03, 0.5), duration: 0.4 }}
            >
              <GXDealCard deal={deal} priority={i < 5} />
            </motion.div>
          ))}
        </div>
      )}

        </div>
      </div>

      {/* Attribution */}
      <p className="text-center text-[10px] text-tertiary pt-4">
        Deal data powered by <a href="https://gxcorner.games" target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2">GX Corner</a>
      </p>
    </div>
  );
}
