"use client";

import { useQuery } from "@tanstack/react-query";
import { useState, useRef, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { getLibrary, getLibraryStats, type LibraryEntry } from "@/lib/api";
import { useAuth } from "@/hooks/useAuth";
import AuthModal from "@/components/AuthModal";
import GameCard from "@/components/GameCard";
import GradientText from "@/components/ui/GradientText";
import { confirmRemoval, statuses, useLibraryChange } from "@/components/LibraryStatusSelector";
import type { LibraryStatus, UserGame } from "@/lib/types";
import { BookOpen, Download, NotebookPen, Search, Trash2 } from "lucide-react";
import LibraryLoading from "./LibraryLoading";

const gradient = "linear-gradient(90deg, #8b5cf6 0%, #a78bfa 25%, #c4b5fd 50%, #a78bfa 75%, #8b5cf6 100%)";
const tabs = { all: "All", ...statuses };
const action = "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-action px-4 text-sm font-semibold text-action-foreground hover:bg-action-hover";

function downloadLibraryView(items: UserGame[], status: string) {
  const games = items.map(item => ({
    slug: item.game?.slug,
    title: item.game?.title,
    gameId: item.gameId,
    status: item.status,
    rating: item.personalRating,
    hoursPlayed: item.hoursPlayed,
    notes: item.notes,
    startedAt: item.startedAt,
    completedAt: item.completedAt,
    addedAt: item.createdAt,
  }));
  const body = JSON.stringify({
    version: 1, exportedAt: new Date().toISOString(), view: status, games,
  }, null, 2);
  const url = URL.createObjectURL(new Blob([body + "\n"], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `verdict-games-library-${status}.json`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}


function LibraryContent({ account }: { account: string }) {
  const params = useSearchParams();
  const status = params.get("status");
  const active = status && Object.hasOwn(tabs, status) ? status as keyof typeof tabs : "all";
  const [title, setTitle] = useState("");
  const [entry, setEntry] = useState<LibraryEntry>();
  const dialog = useRef<HTMLDialogElement>(null);
  const mutation = useLibraryChange(account);
  const library = useQuery({
    queryKey: ["library", account, active],
    queryFn: ({ signal }) => getLibrary(active === "all" ? undefined : active, account, signal),
    retry: false,
  });
  const stats = useQuery({
    queryKey: ["libraryStats", account],
    queryFn: ({ signal }) => getLibraryStats(account, signal),
    retry: false,
  });
  const filter = title.trim().toLocaleLowerCase();
  const shown = library.isSuccess ? library.data.filter(item => !filter || item.game?.title.toLocaleLowerCase().includes(filter)) : [];
  const failed = "Change unconfirmed. Check your connection or reopen the game to see if it changed.";

  function changeTab(key: string) {
    const url = new URL(window.location.href);
    if (key === "all") url.searchParams.delete("status");
    else url.searchParams.set("status", key);
    window.history.pushState(null, "", url);
  }

  return (
    <div className="mx-auto max-w-[1400px] space-y-3 px-4 py-4 sm:space-y-4 sm:py-8">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="flex items-center gap-2 text-2xl font-bold sm:text-3xl">
          <BookOpen aria-hidden="true" className="size-6 text-accent" />
          <GradientText text="My Library" gradient={gradient} />
        </h1>
        {stats.isError ? (
          <p role="alert" className="text-sm text-secondary">Library statistics are temporarily unavailable. <button onClick={() => void stats.refetch()} className="min-h-8 text-accent underline">Try again</button></p>
        ) : stats.data && (
          <p className="text-sm tabular-nums text-secondary">{stats.data.totalHours} hours played · Average rating {stats.data.averageRating || "—"}</p>
        )}
      </div>
      <div role="group" aria-label="Filter library by status" className="hidden flex-wrap gap-1 border-b border-border sm:flex">
        {Object.entries(tabs).map(([key, label]) => (
          <button type="button" key={key} aria-pressed={active === key} onClick={() => changeTab(key)}
            className="flex min-h-11 items-center gap-1.5 border-b-2 border-transparent px-2 text-sm font-medium text-secondary hover:text-foreground aria-pressed:border-accent aria-pressed:text-accent sm:px-3">
            {label}
            {stats.isSuccess && stats.data && <span className="text-xs tabular-nums">{stats.data[key === "all" ? "total" : key as LibraryStatus]}</span>}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <select aria-label="Filter library by status" value={active} onChange={event => changeTab(event.target.value)}
          className="min-h-11 min-w-0 max-w-full rounded-xl border bg-surface px-2 text-sm sm:hidden">
          {Object.entries(tabs).map(([key, label]) => (
            <option key={key} value={key}>{label}{stats.isSuccess && stats.data ? ` (${stats.data[key === "all" ? "total" : key as LibraryStatus]})` : ""}</option>
          ))}
        </select>
        <label className="relative min-w-[5rem] flex-1 sm:max-w-sm">
          <span className="sr-only">Find a game in your library</span>
          <Search className="absolute left-3 top-3.5 hidden size-4 text-secondary min-[360px]:block" aria-hidden="true" />
          <input id="library-title" type="search" placeholder="Search" maxLength={120} value={title}
            onChange={event => setTitle(event.target.value)}
            className="min-h-11 w-full rounded-xl border border-control-border bg-surface px-2 text-base min-[360px]:pl-9 min-[360px]:pr-3 sm:text-sm" />
        </label>
        {shown.length > 0 && <details className="relative ml-auto" onKeyDown={event => {
          if (event.key === "Escape") {
            event.currentTarget.open = false;
            event.currentTarget.querySelector("summary")?.focus();
          }
        }}>
          <summary className="grid size-11 cursor-pointer list-none place-items-center rounded-xl border border-control-border text-secondary hover:text-foreground sm:w-auto sm:px-3">
            <span className="flex items-center gap-2 text-sm"><Download size={16} aria-hidden="true" /><span className="sr-only sm:not-sr-only">Export</span></span>
          </summary>
          <div className="absolute right-0 top-full z-20 mt-1 w-[min(16rem,75vw)] rounded-xl border border-border bg-surface p-3 shadow-lg">
            <button type="button" onClick={() => downloadLibraryView(shown, active)} aria-describedby="library-export-scope"
              className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-foreground hover:underline">
              <Download size={16} aria-hidden="true" /> Export shown games
            </button>
            <span id="library-export-scope" className="block text-xs text-secondary">Private JSON includes ratings, playtime and notes.</span>
          </div>
        </details>}
      </div>
      {mutation.isError && !entry && <p role="alert" className="text-sm text-danger">{failed}</p>}
      {mutation.isPending && <p role="status" className="text-sm">Saving…</p>}
      {mutation.isSuccess && <p role="status" className="text-sm text-secondary">
        {"remove" in mutation.variables ? "Removed from library." : "notes" in mutation.variables ? "Notes saved." : `Saved to ${statuses[mutation.variables.status]}.`}
      </p>}

      {library.isLoading ? <LibraryLoading /> : library.isError ? (
        <div role="alert" className="space-y-3 py-12 text-center">
          <p>Your library could not be loaded.</p>
          <button type="button" onClick={() => void library.refetch()} className={action}>Try again</button>
        </div>
      ) : shown.length > 0 ? (
        <div className="grid grid-cols-2 gap-x-3 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
          {shown.map((item, index) => {
            const name = item.game?.title ?? "game";
            return (
              <div key={item.id} className="flex min-w-0 flex-col gap-2">
                {item.game && <GameCard game={item.game} priority={index < 4} className="flex-1" />}
                <div className="mt-auto">
                  <select id={`library-status-${item.gameId}`} name="status" value={item.status} disabled={mutation.isPending}
                    onChange={event => mutation.mutate({ gameId: item.gameId, expectedUpdatedAt: item.updatedAt, status: event.target.value as LibraryStatus })}
                    aria-label={`Update library status for ${name}`}
                    className="min-h-11 w-full cursor-pointer rounded-lg border border-control-border bg-surface px-2 text-sm">
                    {Object.entries(statuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                  </select>
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <button type="button" aria-label={`Edit notes for ${name}`} disabled={mutation.isPending}
                      className="inline-flex min-h-11 items-center gap-1 text-sm font-medium text-accent hover:underline"
                      onClick={() => { mutation.reset(); setEntry(item); dialog.current?.showModal(); }}>
                      <NotebookPen aria-hidden="true" className="size-4" /> Notes
                    </button>
                    {item.personalRating != null && <span className="text-xs font-bold"><span className="sr-only">Your rating </span>{item.personalRating}</span>}
                    <button type="button" aria-label={`Remove ${name} from library`} disabled={mutation.isPending}
                      className="grid size-11 place-items-center rounded-lg text-secondary hover:text-danger"
                      onClick={() => { if (confirmRemoval(name)) mutation.mutate({ gameId: item.gameId, expectedUpdatedAt: item.updatedAt, remove: true }); }}>
                      <Trash2 aria-hidden="true" className="size-4" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div role="status" className="py-10 text-center">
          <p className="mb-4 text-secondary">{filter ? "No games match this title." : active === "all" ? "Your library is empty" : `No games in ${tabs[active]} yet.`}</p>
          {filter ? <button className={action} onClick={() => setTitle("")}>Clear search</button> :
            <Link prefetch={false} className={action} href="/explore">Explore games</Link>}
        </div>
      )}

      <dialog ref={dialog} aria-labelledby="notes-title" onClose={() => setEntry(undefined)}
        className="m-auto max-h-[85dvh] w-[min(92vw,30rem)] rounded-2xl border border-border bg-surface p-5 text-foreground backdrop:bg-black/70">
        {entry && <form className="space-y-4" onSubmit={event => {
          event.preventDefault();
          if (mutation.isPending) return;
          const notes = String(new FormData(event.currentTarget).get("notes") ?? "");
          mutation.mutate({ gameId: entry.gameId, expectedUpdatedAt: entry.updatedAt, notes }, { onSuccess: () => dialog.current?.close() });
        }}>
          <h2 id="notes-title" className="text-lg font-bold [overflow-wrap:anywhere]">{entry.game?.title}</h2>
          <label className="block text-sm">Private notes
            <textarea name="notes" rows={6} maxLength={5000} defaultValue={entry.notes} readOnly={mutation.isPending}
              className="mt-2 w-full rounded-lg border border-control-border bg-surface-2 p-3 text-base" />
          </label>
          {mutation.isError && <p role="alert" className="text-sm text-danger">{failed}</p>}
          <div className="flex flex-wrap justify-end gap-3">
            <button type="button" className="min-h-11 px-2" onClick={() => dialog.current?.close()}>Cancel</button>
            <button type="submit" disabled={mutation.isPending} className={action}>{mutation.isPending ? "Saving…" : "Save notes"}</button>
          </div>
        </form>}
      </dialog>
    </div>
  );
}

export default function LibraryPage() {
  const { user, hasSession, refreshUser, profileThrottled, loading } = useAuth();
  const [authOpen, setAuthOpen] = useState(false);
  if (loading) return <LibraryLoading />;
  if (!user && hasSession) return <div role="alert" className="space-y-4 px-4 py-16 text-center">
    <h1 className="text-2xl font-bold">Your library is temporarily unavailable</h1>
    <p className="text-sm text-secondary">{profileThrottled
      ? "You are still signed in. Please wait a minute before trying again."
      : "Your session is active, but we could not load your profile."}</p>
    <button onClick={() => void refreshUser()} className={action}>Try again</button>
  </div>;
  if (!user) return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-4 px-6 py-16 text-center">
      <BookOpen aria-hidden="true" className="size-10 text-accent" />
      <h1 className="text-3xl font-bold"><GradientText text="Your Game Library" gradient={gradient} /></h1>
      <p className="text-base leading-relaxed text-secondary">Save games to your wishlist, track what you’re playing and keep private notes.</p>
      <button type="button" onClick={() => setAuthOpen(true)} className={action}>Sign In to Get Started</button>
      <Link href="/explore" prefetch={false} className="inline-flex min-h-11 items-center text-sm font-medium text-accent hover:underline">Explore games</Link>
      <AuthModal isOpen={authOpen} onClose={() => setAuthOpen(false)} message="Sign in to start tracking your games" />
    </div>
  );
  return <Suspense fallback={<LibraryLoading />}><LibraryContent key={user.id} account={user.id} /></Suspense>;
}
