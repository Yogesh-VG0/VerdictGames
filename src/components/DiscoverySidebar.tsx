"use client";

import { SlidersHorizontal } from "lucide-react";
import { useCallback, useState, type ReactNode } from "react";
import Sheet from "@/components/ui/Sheet";

/** Filters sit beside results on desktop and open in a sheet elsewhere.
 * Only one copy of the controls is rendered, so their ids stay unique. */
export default function DiscoverySidebar({ label, summary, count = 0, children, desktopOnly, toolbar, chips, onClear, results, draft }: {
  label: string;
  summary?: string;
  count?: number;
  children: ReactNode;
  desktopOnly?: ReactNode;
  toolbar?: ReactNode;
  chips?: ReactNode;
  onClear?: () => void;
  results?: string;
  draft?: { begin: () => void; cancel: () => void; apply: () => void; error?: string };
}) {
  const [open, setOpen] = useState(false);
  const cancel = draft?.cancel;
  const close = useCallback(() => {
    setOpen(false);
    cancel?.();
  }, [cancel]);
  return (
    <aside aria-label={label} className="discovery-sidebar space-y-3 lg:space-y-4">
      <div className="flex items-center gap-2 lg:hidden">
        <button id="discovery-filters" type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => { draft?.begin(); setOpen(true); }}
          className="inline-flex min-h-11 min-w-0 shrink-0 items-center gap-2 rounded-xl border border-control-border bg-surface px-3 text-sm font-medium text-foreground focus-visible:outline-2 focus-visible:outline-accent">
          <SlidersHorizontal size={16} aria-hidden="true" className="max-[360px]:hidden" />Filters
          {count > 0 && <span className="max-[360px]:sr-only grid min-w-5 place-items-center rounded-full bg-accent px-1.5 text-xs font-bold leading-5 text-accent-foreground">{count}<span className="sr-only"> active</span></span>}
        </button>
        {toolbar ?? (summary && <span className="ml-auto truncate text-xs text-secondary">{summary}</span>)}
      </div>
      {chips}
      {!open && <div className="discovery-controls hidden space-y-4 lg:block">{desktopOnly}{children}</div>}
      <Sheet open={open} onClose={close} title="Filters" footer={<>
        {draft?.error && <p role="alert" className="w-full text-sm text-danger">{draft.error}</p>}
        {onClear && (draft || count > 0) && <button type="button" onClick={onClear}
          className="min-h-11 rounded-xl border border-control-border px-4 text-sm font-medium">Clear all</button>}
        <button type="button" disabled={Boolean(draft?.error)}
          onClick={() => { draft?.apply(); setOpen(false); }} className="min-h-11 flex-1 disabled:opacity-50 rounded-xl bg-accent px-4 text-sm font-semibold text-accent-foreground">{draft ? "Apply filters" : results ?? "Show results"}</button>
      </>}>
        <div className="space-y-5">{children}</div>
      </Sheet>
    </aside>
  );
}
