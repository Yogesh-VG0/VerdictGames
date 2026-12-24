"use client";

import { useId, useSyncExternalStore } from "react";
import { ArrowUpRight, Info, UsersRound, X } from "lucide-react";
import { PLAYER_ACTIVITY_FRESH_MS } from "@/lib/utils/trending";
import { cn } from "@/lib/utils";
import type { growthEvidence } from "@/lib/utils/growth-caption";
import SteamObservationTime from "./SteamObservationTime";

const compactPlayers = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

// One clock for the entire rail. Re-evaluate cached server labels after hydration
// and when a sleeping tab becomes visible, even if the collection hasn't refetched.
const listeners = new Set<() => void>();
let timer: number | undefined;
let now = 0;
function tick() {
  now = Date.now();
  listeners.forEach(refresh => refresh());
}
function subscribe(refresh: () => void) {
  listeners.add(refresh);
  if (listeners.size === 1) {
    tick();
    timer = window.setInterval(tick, 60_000);
    document.addEventListener("visibilitychange", tick);
  }
  return () => {
    listeners.delete(refresh);
    if (!listeners.size) {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    }
  };
}
const snapshot = () => now;
const serverSnapshot = () => 0;

export function observationAge(observed: number, clock: number) {
  const age = clock - observed;
  if (!clock) return null;
  if (age < 0 || !Number.isFinite(age)) return { stale: true, ageLabel: "Time unverified" };
  const minutes = Math.floor(age / 60_000);
  const span = minutes < 1 ? "just now" : minutes < 60 ? `${minutes}m ago` :
    minutes < 1440 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1440)}d ago`;
  return { stale: age > PLAYER_ACTIVITY_FRESH_MS, ageLabel: `Updated ${span}` };
}

export default function CardActivity({ title, count, observedAt, growth, historical }: {
  title: string;
  count: number;
  observedAt: string;
  growth: ReturnType<typeof growthEvidence>;
  historical: boolean;
}) {
  const id = useId();
  const age = observationAge(Date.parse(observedAt), useSyncExternalStore(subscribe, snapshot, serverSnapshot));
  const stale = historical || age?.stale;
  const exact = count.toLocaleString("en-US");
  const signal = stale ? "Historical sample" : growth ? "Player growth" : "Player count";

  return (
    <>
      <button type="button" popoverTarget={id} aria-haspopup="dialog"
        aria-label={[`Steam activity for ${title}`, signal, `${exact} players`, growth?.change].filter(Boolean).join(", ")}
        className="relative z-20 inline-flex min-h-9 max-w-full w-fit items-center flex-wrap gap-x-1 gap-y-0.5 rounded-md text-[11px] font-medium tabular-nums text-secondary hover:text-accent focus-visible:outline-2 focus-visible:outline-accent @min-[146px]/activity:gap-x-2 @min-[146px]/activity:text-xs">
        <span className="inline-flex items-center gap-1">
          <UsersRound aria-hidden className="size-3 @min-[146px]/activity:size-3.5" />{compactPlayers.format(count)}
        </span>
        {growth && <span className={cn("inline-flex items-center font-semibold",
          !stale && "text-pixel-green")}>
          <ArrowUpRight aria-hidden className="hidden size-3.5 @min-[146px]/activity:block" />{growth.change}
        </span>}
        {stale && <span className="text-[11px]">Past</span>}
        <Info aria-hidden className="size-3 text-secondary" />
      </button>
      <span id={id} role="dialog" popover="auto" aria-labelledby={id+"-title"}
        className="fixed inset-0 m-auto h-fit max-h-[85dvh] w-[min(21rem,90vw)] overflow-y-auto rounded-2xl border border-border bg-surface p-5 text-left text-sm leading-5 text-foreground shadow-xl backdrop:bg-black/30">
        <span id={id+"-title"} className="block pr-8 font-semibold [overflow-wrap:anywhere]">{title}</span>
        <button type="button" aria-label="Close Steam activity" popoverTarget={id} popoverTargetAction="hide"
          className="absolute top-2.5 right-2.5 grid size-10 place-items-center rounded-full hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent">
          <X aria-hidden className="size-4" />
        </button>
        <span className="mt-4 block text-xl font-semibold tabular-nums">{exact} Steam players</span>
        {growth && <span className="mt-1 block font-medium">{growth.caption}</span>}
        <span className="mt-3 block text-sm text-secondary">
          {stale ? "Historical observation. " : ""}
          {age && <span className="block">{age.ageLabel}</span>}
          Observed <SteamObservationTime observedAt={observedAt} />
        </span>
        <span className="mt-3 block border-t border-border pt-3 text-xs text-secondary">
          Steam counts reflect a single observation. Recent activity covers the past 24 hours.
          {growth && " Growth compares the closest sample 21–27 hours earlier. The previous count is estimated from rounded growth."}
        </span>
      </span>
    </>
  );
}
