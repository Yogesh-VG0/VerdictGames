// This fallback travels with the document and Flight response. Reserve the
// hero and first panels without serializing every below-the-fold placeholder.
export default function GameDetailLoading() {
  return (
    <div role="status" className="min-h-screen">
      <span className="sr-only">Loading game details…</span>
      <div aria-hidden="true" className="motion-safe:animate-pulse">
        <div className="flex min-h-[17.5rem] items-end bg-gradient-to-t from-surface via-surface-2 to-accent/10 md:min-h-[clamp(20rem,48vh,32rem)]">
          <div className="mx-auto w-full max-w-[1400px] space-y-3 px-4 pb-4 md:pb-8">
            <div className="h-5 w-32 rounded-full bg-accent/20" />
            <div className="h-10 w-4/5 max-w-lg rounded-xl bg-foreground/10 md:h-14" />
            <div className="h-4 w-1/2 max-w-xs rounded-lg bg-foreground/10" />
          </div>
        </div>
        <div className="mx-auto max-w-[1400px] px-4 py-3 sm:py-5">
          <div className="mb-6 h-11 max-w-md rounded-xl bg-surface-2" />
          <div className="grid gap-8 lg:grid-cols-12">
            <div className="space-y-5 rounded-2xl border border-border bg-surface p-5 lg:col-span-8">
              <div className="size-20 rounded-xl bg-accent/15" />
              <div className="h-4 rounded-lg bg-surface-2" />
              <div className="h-4 w-3/4 rounded-lg bg-surface-2" />
            </div>
            <div className="hidden rounded-2xl border border-border bg-surface lg:col-span-4 lg:block" />
          </div>
        </div>
      </div>
    </div>
  );
}
