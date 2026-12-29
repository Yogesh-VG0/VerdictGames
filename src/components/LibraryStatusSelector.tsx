"use client";

import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { Check, ChevronDown, Plus, Trash2 } from "lucide-react";
import { getLibrary, removeFromLibrary, updateLibraryGame } from "@/lib/api";
import { useAuth } from "@/hooks/useAuth";
import type { LibraryStatus } from "@/lib/types";

export const statuses = {
  wishlist: "Wishlist",
  playing: "Playing",
  completed: "Completed",
  paused: "Paused",
  dropped: "Dropped",
} satisfies Record<LibraryStatus, string>;

type Change = { gameId: string; expectedUpdatedAt?: string } & ({ remove: true } | { status: LibraryStatus } | { notes: string });

export function useLibraryChange(account: string) {
  const client = useQueryClient();
  return useMutation({
    mutationKey: ["library", account],
    mutationFn: async (change: Change) => "remove" in change
      ? removeFromLibrary(change.gameId, account, change.expectedUpdatedAt)
      : updateLibraryGame(change, account),
    // A timeout can follow a successful commit. Read back before permitting another change.
    retry: false,
    networkMode: "always",
    gcTime: 0,
    onSettled: async () => {
      await Promise.all(["library", "libraryStats"].map(scope =>
        client.invalidateQueries({ queryKey: [scope, account] })));
    },
  });
}

export function confirmRemoval(title: string) {
  return window.confirm(`Remove ${title} from your library? This also deletes your notes, playtime and personal rating for this game.`);
}

const triggerStyle = "flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-action px-3 py-2 text-sm font-semibold text-action-foreground hover:bg-action-hover focus-visible:ring-2 focus-visible:ring-accent";

export default function LibraryStatusSelector({ gameId, title, onAuthRequired }: {
  gameId: string; title: string; onAuthRequired: () => void;
}) {
  const { user, loading, hasSession, refreshUser, profileThrottled } = useAuth();
  if (!user) return (
    <button type="button" className={triggerStyle} disabled={loading}
      onClick={hasSession ? () => void refreshUser() : onAuthRequired}>
      <Plus aria-hidden="true" className="size-4 shrink-0" />
      {hasSession ? (profileThrottled ? "Retry in a minute" : "Retry library") : "Add to Library"}
    </button>
  );
  return <SavedStatus key={user.id + gameId} account={user.id} gameId={gameId} title={title} />;
}

function SavedStatus({ account, gameId, title }: { account: string; gameId: string; title: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const library = useQuery({
    queryKey: ["library", account, "all"],
    queryFn: ({ signal }) => getLibrary(undefined, account, signal),
    staleTime: 30_000,
    retry: false,
  });
  const mutation = useLibraryChange(account);
  const current = library.data?.find(item => item.gameId === gameId);
  const status = current?.status;

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  function change(next: Change) {
    if (mutation.isPending) return;
    close();
    mutation.mutate({ ...next, expectedUpdatedAt: current?.updatedAt });
  }

  return (
    <div className="relative" onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }} onKeyDown={event => { if (open && event.key === "Escape") close(); }}>
      <button type="button" className={triggerStyle} aria-expanded={open} ref={trigger}
        aria-disabled={mutation.isPending || library.isLoading}
        onClick={() => {
          if (mutation.isPending || library.isLoading) return;
          if (library.isError) { void library.refetch(); return; }
          setOpen(!open);
        }}>
        {status ? <Check className="size-4" /> : <Plus className="size-4" />}
        {library.isError ? "Retry library" : mutation.isPending ? "Saving…" : library.isLoading ? "Checking…" : status ? statuses[status] : "Add to Library"}
        <ChevronDown aria-hidden="true" className="size-4" />
      </button>
      {open && !library.isError && (
        <div role="group" aria-label="Choose a library status" className="absolute left-0 top-full z-40 mt-1 max-h-[48dvh] min-w-full overflow-auto rounded-xl border border-border bg-surface shadow-xl">
          {Object.entries(statuses).map(([key, label]) => (
            <button key={key} type="button" aria-pressed={status === key}
              onClick={() => key === status ? close() : change({ gameId, status: key as LibraryStatus })}
              className="flex min-h-11 w-full items-center justify-between gap-1 px-3 text-sm hover:bg-elevated aria-pressed:text-accent">
              {label}{status === key && <Check className="size-4" />}
            </button>
          ))}
          {status && <button type="button" className="flex min-h-11 w-full items-center gap-2 border-t border-border px-3 text-sm text-danger"
            onClick={() => { if (confirmRemoval(title)) change({ gameId, remove: true }); }}>
            <Trash2 aria-hidden="true" className="size-4" /> Remove from Library
          </button>}
        </div>
      )}
      {mutation.isError && <p role="alert" className="mt-2 text-sm text-danger">Change unconfirmed. Check your library before trying again.</p>}
      {mutation.isSuccess && !library.isError && (
        <p role="status" className="mt-1 text-xs text-secondary">
          {status ? "Saved. " : "Removed. "}
          <Link href={status ? `/library?status=${status}` : "/library"} prefetch={false} className="inline-flex min-h-6 items-center text-accent underline">View Library</Link>
        </p>
      )}
    </div>
  );
}
