import { CatalogueCardSkeleton } from "@/components/CatalogueCardArtwork";
import { cn } from "@/lib/utils";

export function DiscoveryResultsSkeleton({ compact = false, count = 10 }: { compact?: boolean; count?: number }) {
  return (
    <div className={cn("grid gap-3 sm:gap-4", compact ? "grid-cols-1" : "discovery-grid grid-cols-2")} aria-hidden="true">
      {Array.from({ length: count }, (_, index) => <CatalogueCardSkeleton key={index} compact={compact} />)}
    </div>
  );
}

export function DiscoveryLoading({ route }: { route: "explore" | "browse" }) {
  const explore = route === "explore";
  return (
    <div className="mx-auto max-w-[1400px] space-y-6 px-4 py-8 sm:py-10" aria-busy="true">
      <header className="space-y-2">
        <h1 className="text-2xl font-bold text-foreground sm:text-3xl">{explore ? "Explore Games" : "Browse Games"}</h1>
        <p role="status" className="text-sm text-secondary">Loading games…</p>
      </header>
      {!explore && <div className="h-11 rounded-xl border border-border bg-surface" aria-hidden="true" />}
      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap" aria-hidden="true">
        {Array.from({ length: explore ? 5 : 4 }, (_, index) => (
          <div key={index} className="h-11 rounded-xl border border-border bg-surface sm:w-32" />
        ))}
      </div>
      <div className="discovery-layout">
        <div className="discovery-sidebar rounded-xl border border-border bg-surface p-3 lg:p-4" aria-hidden="true">
          <div className="h-5 w-20 rounded bg-surface-2" />
          <div className="hidden gap-4 pt-4 lg:grid">
            {Array.from({ length: explore ? 3 : 6 }, (_, index) => (
              <div key={index} className="space-y-2">
                <div className="h-3 w-16 rounded bg-surface-2" />
                <div className="h-11 rounded-lg border border-border bg-surface-2" />
              </div>
            ))}
          </div>
        </div>
        <div className="min-w-0 space-y-4">
          <div className="flex h-11 items-center justify-between" aria-hidden="true">
            <div className="h-5 w-36 rounded bg-surface-2" />
            <div className="h-10 w-20 rounded-xl border border-border bg-surface" />
          </div>
          <DiscoveryResultsSkeleton />
        </div>
      </div>
    </div>
  );
}
