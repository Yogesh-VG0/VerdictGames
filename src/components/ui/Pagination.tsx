"use client";

import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";

interface PaginationProps {
  currentPage: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  pageHref?: (page: number) => string;
  className?: string;
}

// Keep native links for crawlers, open-in-new-tab and copying while retaining
// client-side filters, view preferences and scroll on ordinary navigation.
export function PageLink({ children, href, label, rel, onNavigate, className, current = false, disabled = false }: {
  children: ReactNode; href?: string; label?: string; rel?: 'prev' | 'next';
  onNavigate: () => void; className: string; current?: boolean; disabled?: boolean;
}) {
  if (href && !disabled && !current) {
    return <a href={href} rel={rel} aria-label={label} className={className} onClick={event => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      event.preventDefault();
      onNavigate();
    }}>{children}</a>;
  }
  return <button type="button" disabled={disabled} aria-label={label} aria-current={current ? 'page' : undefined}
    className={className} onClick={onNavigate}>{children}</button>;
}

/**
 * Smart pagination with page numbers, ellipsis, manual page input, and responsive design.
 * Shows first/last, prev/next, a window of nearby pages, and a "Go to" input.
 */
export default function Pagination({
  currentPage,
  totalPages,
  onPageChange,
  pageHref,
  className,
}: PaginationProps) {
  const [goToValue, setGoToValue] = useState("");
  const [showGoTo, setShowGoTo] = useState(false);

  if (totalPages <= 1) return null;

  const pages = buildPageNumbers(currentPage, totalPages);

  const handleGoTo = () => {
    const num = Number(goToValue);
    if (Number.isInteger(num) && num >= 1 && num <= totalPages) {
      onPageChange(num);
      setGoToValue("");
      setShowGoTo(false);
    }
  };

  return (
    <div className={cn("flex flex-col items-center gap-2 pt-4", className)}>
      <nav
        aria-label="Pagination"
        className="flex items-center gap-1 sm:gap-1.5"
      >
        {/* First page */}
        <PageLink
          href={currentPage <= 1 ? undefined : pageHref?.(1)}
          onNavigate={() => onPageChange(1)}
          disabled={currentPage <= 1}
          label="First page"
          className={cn(navBtnClass, "hidden sm:flex")}
        >
          <ChevronsLeft className="w-4 h-4" />
        </PageLink>

        {/* Previous */}
        <PageLink rel="prev"
          href={currentPage <= 1 ? undefined : pageHref?.(currentPage - 1)}
          onNavigate={() => onPageChange(currentPage - 1)}
          disabled={currentPage <= 1}
          label="Previous page"
          className={navBtnClass}
        >
          <ChevronLeft className="w-4 h-4" />
        </PageLink>

        <button aria-current="page" aria-expanded={showGoTo} className="min-[560px]:hidden min-h-11 rounded-lg bg-surface-2 px-3 py-2 text-sm tabular-nums" onClick={()=>setShowGoTo(value=>!value)}>
          Page {currentPage} of {totalPages} <span aria-hidden="true">⌄</span>
        </button>
        {/* Page numbers */}
        <div className="hidden min-[560px]:flex items-center gap-1">
          {pages.map((p, i) =>
            p === "..." ? (
              <button
                key={`ellipsis-${i}`}
                onClick={() => setShowGoTo((v) => !v)}
                className="w-11 h-11 flex items-center justify-center text-xs text-tertiary hover:text-secondary transition-colors cursor-pointer"
                aria-label="Go to page"
                title="Click to jump to a page"
              >
                &hellip;
              </button>
            ) : (
              <PageLink
                key={p}
                href={pageHref?.(p)}
                onNavigate={() => onPageChange(p)}
                current={p === currentPage}
                className={cn(
                  "inline-flex items-center justify-center min-w-11 h-11 px-1.5 rounded-lg text-xs font-medium tabular-nums transition-all",
                  p === currentPage
                    ? "bg-accent text-accent-foreground shadow-sm shadow-accent/20"
                    : "text-secondary hover:text-foreground hover:bg-surface-2"
                )}
              >
                {p}
              </PageLink>
            )
          )}
        </div>

        {/* Next */}
        <PageLink rel="next"
          href={currentPage >= totalPages ? undefined : pageHref?.(currentPage + 1)}
          onNavigate={() => onPageChange(currentPage + 1)}
          disabled={currentPage >= totalPages}
          label="Next page"
          className={navBtnClass}
        >
          <ChevronRight className="w-4 h-4" />
        </PageLink>

        {/* Last page */}
        <PageLink
          href={currentPage >= totalPages ? undefined : pageHref?.(totalPages)}
          onNavigate={() => onPageChange(totalPages)}
          disabled={currentPage >= totalPages}
          label="Last page"
          className={cn(navBtnClass, "hidden sm:flex")}
        >
          <ChevronsRight className="w-4 h-4" />
        </PageLink>
      </nav>

      {/* Go-to-page input */}
      {showGoTo && (
        <form
          onSubmit={(e) => { e.preventDefault(); handleGoTo(); }}
          className="flex items-center gap-2 animate-fade-in"
        >
          <span className="text-xs text-secondary">Go to</span>
          <input
            id="pagination-go-to-page"
            name="page"
            type="number" required inputMode="numeric"
            min={1}
            max={totalPages}
            value={goToValue}
            onChange={(e) => setGoToValue(e.target.value)}
            placeholder={String(currentPage)}
            aria-label="Go to page"
            className="w-20 h-11 px-2 text-base text-center rounded-lg border border-border bg-surface-2 text-foreground placeholder:text-tertiary focus:outline-none focus:ring-1 focus:ring-accent/40 tabular-nums [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
            autoFocus
          />
          <span className="text-xs text-tertiary">of {totalPages.toLocaleString()}</span>
          <button
            type="submit"
            className="h-11 px-4 text-sm font-medium rounded-lg bg-accent text-accent-foreground hover:bg-accent-hover transition-colors"
          >
            Go
          </button>
        </form>
      )}
    </div>
  );
}

const navBtnClass =
  "w-11 h-11 flex items-center justify-center rounded-lg text-secondary hover:text-foreground hover:bg-surface-2 disabled:opacity-30 disabled:cursor-not-allowed transition-all";

/**
 * Builds an array of page numbers (and "..." ellipsis markers) to display.
 * Always shows first page, last page, and a window around the current page.
 *
 * Examples (window = 1):
 *   Page 1 of 100  → [1, 2, 3, "...", 100]
 *   Page 5 of 100  → [1, "...", 4, 5, 6, "...", 100]
 *   Page 99 of 100 → [1, "...", 98, 99, 100]
 *   Page 3 of 5    → [1, 2, 3, 4, 5]
 */
function buildPageNumbers(
  current: number,
  total: number,
  window = 1
): (number | "...")[] {
  // If total pages is small enough, show all
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }

  const pages: (number | "...")[] = [];
  const rangeStart = Math.max(2, current - window);
  const rangeEnd = Math.min(total - 1, current + window);

  // Always show page 1
  pages.push(1);

  // Left ellipsis
  if (rangeStart > 2) {
    pages.push("...");
  } else if (rangeStart === 2) {
    pages.push(2);
  }

  // Window around current page
  for (let i = rangeStart; i <= rangeEnd; i++) {
    if (!pages.includes(i)) pages.push(i);
  }

  // Right ellipsis
  if (rangeEnd < total - 1) {
    pages.push("...");
  } else if (rangeEnd === total - 1) {
    if (!pages.includes(total - 1)) pages.push(total - 1);
  }

  // Always show last page
  if (!pages.includes(total)) pages.push(total);

  return pages;
}
