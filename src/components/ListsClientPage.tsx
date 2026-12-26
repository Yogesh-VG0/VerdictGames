"use client";

import { useState } from "react";
import { useCollectionLocation } from '@/hooks/useCollectionLocation';
import Link from "next/link";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { getCuratedListSummaries } from "@/lib/api";
import type { ListSummaries } from '@/lib/services/lists';
import Pagination from '@/components/ui/Pagination';
import { useAuth } from "@/hooks/useAuth";
import SafeImage from "@/components/ui/SafeImage";
import { OrientedCardImage } from "@/components/CatalogueCardArtwork";
import { Skeleton } from "@/components/ui/Skeleton";
import { ListPlus, Loader2, BookOpen } from "lucide-react";
import GradientText from "@/components/ui/GradientText";

const gridItem = {
  hidden: { opacity: 0, y: 20 },
  show: { opacity: 1, y: 0, transition: { duration: 0.35, ease: "easeOut" as const } },
};

export default function ListsPage({ initialData }: { initialData?: ListSummaries }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<"all" | "mine">("all");
  const { params, page:publicPage, navigate } = useCollectionLocation();
  const [privatePage,setPrivatePage] = useState(1);
  const kind=params.get('type');
  const collectionType = tab==='all' && (kind==='community' || kind==='editorial') ? kind : 'all';
  const page=tab==='mine' ? privatePage : publicPage;
  const setPage=(page:number)=>tab==='mine' ? setPrivatePage(page) : navigate({page},true);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: [tab === 'mine' ? 'privateLists' : 'lists', page, collectionType, tab === 'mine' ? user?.id : null],
    queryFn: () => getCuratedListSummaries(page, tab === 'mine' ? 'mine' : 'public', undefined, collectionType),
    initialData: tab === 'all' && page === 1 && collectionType === 'all' ? initialData : undefined,
    staleTime: tab === 'mine' ? 0 : 300_000,
    enabled: tab !== 'mine' || Boolean(user),
    retry: false,
  });

  const seedMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/admin/seed-lists", { method: "POST" });
      const json = await res.json();
      if (!json.success) throw new Error(json.error ?? "Seed failed");
      return json.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["lists"] });
    },
  });

  const displayLists = tab === 'mine' && !user ? undefined : data?.items;

  return (
    <div className="max-w-[1400px] mx-auto px-4 py-6 space-y-6 overflow-x-hidden">
      <motion.div
        initial={false}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4 }}
        className="space-y-1"
      >
        <h1 className="text-2xl font-bold text-foreground flex items-center gap-3">
          <BookOpen className="w-6 h-6 text-emerald-500" />
          <GradientText text="Game Lists" gradient="linear-gradient(90deg, #10b981 0%, #34d399 25%, #6ee7b7 50%, #34d399 75%, #10b981 100%)" />
        </h1>
      </motion.div>

      {/* Tabs */}
      {user && (
        <div className="flex gap-2">
          {[
            { id: "all" as const, label: "All Lists" },
            { id: "mine" as const, label: "My Lists" },
          ].map((t) => (
            <button
              key={t.id}
              onClick={() => { setTab(t.id); setPrivatePage(1); }}
              aria-pressed={tab === t.id}
              className={`px-4 py-2 rounded-xl text-sm font-medium transition-all ${
                tab === t.id
                  ? "bg-accent text-accent-foreground shadow-lg shadow-accent/20"
                  : "bg-surface border border-border text-secondary hover:text-foreground"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}

      {tab === 'all' && <div role="group" className="flex flex-wrap gap-2" aria-label="Collection type">{(['all','editorial','community'] as const).map(type => <button key={type} aria-pressed={collectionType === type} onClick={() => { navigate({type:type==='all'?null:type,page:1}); }} className={`min-h-11 rounded-xl border px-3 text-sm sm:px-4 ${collectionType === type ? 'border-accent/40 bg-accent/10 text-accent' : 'border-border text-secondary'}`}>{type === 'all' ? 'All' : type === 'editorial' ? 'Editorial' : 'Community'}</button>)}</div>}
      {isError ? <div role="alert" className="rounded-2xl border border-border bg-surface p-6"><p>Collections are temporarily unavailable.</p><button className="mt-3 text-accent underline" onClick={() => refetch()}>Try again</button></div> : isLoading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="rounded-2xl border border-border overflow-hidden">
              <Skeleton className="aspect-[3/1] w-full" />
              <div className="p-4 space-y-2">
                <Skeleton className="h-5 w-3/4" />
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-3 w-2/3" />
              </div>
            </div>
          ))}
        </div>
      ) : displayLists && displayLists.length > 0 ? (
        <motion.div
          initial={false}
          animate="show"
          variants={{ show: { transition: { staggerChildren: 0.07 } } }}
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4"
        >
          {displayLists.map((list, index) => (
            <motion.div key={list.id} variants={gridItem}>
              <Link
                href={list.isPublic===false?`/library/lists/${list.slug}`:`/lists/${list.slug}`}
                prefetch={false}
                className="group h-full rounded-2xl border border-border bg-surface overflow-hidden hover:border-border-hover hover:shadow-lg hover:shadow-accent/5 transition-all duration-300 block"
              >
                <div className="relative aspect-[3/1] overflow-hidden">
                  {(() => {
                    const coverGames = list.games
                      .filter((g) => g.coverImage)
                      .slice(0, 4);
                    if (coverGames.length > 0) {
                      return (
                        <div className="flex h-full w-full justify-center gap-0.5 bg-surface-2">
                          {coverGames.map((g) => (
                            <div key={g.id} className="relative h-full min-w-0 max-w-[33.33%] flex-1 overflow-hidden">
                              <OrientedCardImage
                                image={g.coverImage}
                                layout="portrait"
                                alt="" priority={index === 0}
                                sizes="(max-width: 640px) 25vw, (max-width: 1024px) 12vw, 9vw"
                                className="object-cover transition-transform duration-200 motion-safe:group-hover:scale-[1.03]"
                                fallbackClassName="flex items-center justify-center bg-surface-2"
                              />
                            </div>
                          ))}
                        </div>
                      );
                    } else if (list.coverImage) {
                      return (
                        <SafeImage
                          src={list.coverImage}
                          alt={list.title}
                          fill
                          sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
                          className="object-cover transition-transform duration-300 group-hover:scale-105"
                        />
                      );
                    } else {
                      return (
                        <div className="w-full h-full bg-surface-2 flex items-center justify-center">
                          <ListPlus className="w-8 h-8 text-tertiary" />
                        </div>
                      );
                    }
                  })()}
                </div>
                <div className="p-4 space-y-2 sm:p-5">
                  <div className="flex items-center justify-between gap-2 text-xs font-medium">
                    <span className="text-accent">{list.isPublic === false ? 'Private' : list.isSystemManaged ? 'Editorial' : 'Community'}</span>
                    <span className="tabular-nums text-secondary">{list.gameCount} {list.gameCount === 1 ? "game" : "games"}</span>
                  </div>
                  <h2 className="text-lg font-bold leading-snug [overflow-wrap:anywhere] text-foreground group-hover:text-accent transition-colors">
                    {list.title}
                  </h2>
                  {list.isSystemManaged && list.tags?.some(tag => tag.toLowerCase() !== "editorial") && (
                    <p className="truncate text-xs font-medium text-secondary">{list.tags.filter(tag => tag.toLowerCase() !== "editorial").slice(0,3)
                      .map(tag => tag.replaceAll("-", " ")).join(' · ')}</p>
                  )}
                  {list.description?.trim() && (
                    <p className="text-sm leading-relaxed text-secondary line-clamp-2">{list.description}</p>
                  )}
                  {!list.isSystemManaged && list.curatedBy?.trim() && (
                    <p className="break-words text-xs text-tertiary">by {list.curatedBy}</p>
                  )}
                </div>
              </Link>
            </motion.div>
          ))}
        </motion.div>
      ) : (
        <div className="text-center py-16 space-y-4 rounded-2xl border border-border bg-surface">
          <ListPlus className="w-10 h-10 text-accent mx-auto" />
          <p role="status" className="text-foreground font-semibold text-lg">
            {page > 1 ? 'No collections on this page' : tab === 'mine' ? 'You have no lists yet' : collectionType === 'community' ? 'No public community lists yet'
              : collectionType === 'editorial' ? 'No editorial picks yet' : 'No public lists yet'}
          </p>
          <p className="text-sm text-secondary max-w-md mx-auto">
            {page > 1 ? <button className="min-h-11 text-accent" onClick={() => setPage(1)}>Return to the first page</button>
              : tab === 'mine' ? 'Your public and private lists will appear here.'
              : collectionType === 'community' ? 'Lists shared publicly by players will appear here.'
              : collectionType === 'editorial' ? 'Collections selected by our editors will appear here.'
              : 'Explore games by genre or platform while you wait for new collections.'}
          </p>
          <div className="flex flex-col sm:flex-row justify-center gap-3 pt-2">
            <Link prefetch={false} href="/search?sort=top-rated" className="px-4 py-2 text-sm font-medium text-accent border border-accent/30 rounded-xl hover:bg-accent/10 transition-colors">
              Browse Verdict Picks
            </Link>
            <Link prefetch={false} href="/search?sort=trending" className="px-4 py-2 text-sm font-medium text-accent-foreground bg-accent rounded-xl hover:bg-accent-hover transition-colors">
              Explore Trending
            </Link>
          </div>
          {/* Admin-only seed button */}
          {user?.role === "admin" && tab === 'all' && collectionType !== 'community' && (
            <div className="pt-4 border-t border-border mt-4 mx-auto max-w-xs">
              <button
                onClick={() => {
                  if (window.confirm("Replace memberships in the system editorial collections? User-owned lists are unchanged.")) {
                    seedMutation.mutate();
                  }
                }}
                disabled={seedMutation.isPending}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium bg-pixel-cyan/10 text-pixel-cyan border border-pixel-cyan/20 rounded-xl hover:bg-pixel-cyan/20 transition-all disabled:opacity-50"
              >
                {seedMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <ListPlus className="w-4 h-4" />}
                {seedMutation.isPending ? "Seeding..." : "Seed Editorial Lists"}
              </button>
              {seedMutation.isSuccess && (
                <p className="text-xs text-pixel-green mt-2">Lists seeded! Refreshing...</p>
              )}
              {seedMutation.isError && (
                <p className="text-xs text-danger mt-2">Failed to seed lists.</p>
              )}
            </div>
          )}
        </div>
      )}
      {data && (page > 1 || data.hasNext) && <Pagination currentPage={page} totalPages={page + (data.hasNext ? 1 : 0)} onPageChange={setPage} />}
    </div>
  );
}
