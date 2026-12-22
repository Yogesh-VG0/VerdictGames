"use client";

import { SlidersHorizontal, ChevronDown } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";

export default function DiscoverySidebar({ label, summary, children }: {
  label: string;
  summary: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  function closeFilters() {
    setOpen(false);
    trigger.current?.focus();
  }
  return (
    <aside aria-label={label} className="discovery-sidebar"
      onKeyDown={event => {
        if (open && event.key === "Escape" && !event.defaultPrevented && trigger.current?.offsetWidth) {
          event.preventDefault();
          closeFilters();
        }
      }}>
      <button ref={trigger} type="button" aria-expanded={open} aria-controls={id}
        onClick={() => setOpen(value => !value)}
        className="flex min-h-11 w-full items-center gap-2 rounded-xl border border-border bg-surface px-3 text-sm text-foreground lg:hidden">
        <SlidersHorizontal size={16} aria-hidden="true" />
        Filters
        <span className="ml-auto truncate text-xs text-secondary">{summary}</span>
        <ChevronDown size={16} aria-hidden="true" className={open ? "rotate-180 motion-safe:transition-transform" : "motion-safe:transition-transform"} />
      </button>
      <div id={id} className={open ? "mt-4 space-y-4 lg:mt-0" : "hidden space-y-4 lg:block"}>
        {children}
        {open && <button type="button" onClick={closeFilters}
          className="min-h-11 w-full rounded-xl bg-accent font-medium text-accent-foreground lg:hidden">
          Show results
        </button>}
      </div>
    </aside>
  );
}
