import Link from 'next/link';
import type { CSSProperties } from 'react';
import { ArrowRight } from 'lucide-react';

// Column counts used by .vg-game-grid, from phones to wide screens.
const columns = [2, 3, 4, 6] as const;

/** Places left in the last row at each grid width, and the widths with none. */
export function rowEnd(count: number) {
  const gaps = columns.map(size => (size - count % size) % size);
  return {
    style: Object.fromEntries(columns.map((size, i) => ['--end-' + size, gaps[i]])) as CSSProperties,
    full: columns.filter((_, i) => !gaps[i]).join(' '),
    needed: count > 0 && gaps.some(Boolean),
  };
}

/**
 * For grids of one, two or three columns whose cards can grow. The first card
 * takes the spare places, so two or three columns always end evenly.
 */
export function leadSpan(count: number): { cell: string; card: string } {
  if (count < 2) return { cell: count ? 'sm:col-span-2 lg:col-span-3' : '', card: count ? 'sm:flex' : '' };
  const two = count % 2 === 1;
  const three = count % 3;
  const wide = three === 1 ? 'lg:col-span-3' : three === 2 ? 'lg:col-span-2' : two ? 'lg:col-span-1' : '';
  return {
    cell: [two && 'sm:col-span-2', wide].filter(Boolean).join(' '),
    card: [two && 'sm:flex', three ? 'lg:flex' : two && 'lg:block'].filter(Boolean).join(' '),
  };
}

/**
 * Completes the last row of a game grid with one useful next step, so a page
 * never ends on a ragged gap. It spans exactly the places that are left.
 */
export default function RowEnd({ count, title, href, label, onClick }: {
  count: number; title: string; label: string; href?: string; onClick?: () => void;
}) {
  const { style, full, needed } = rowEnd(count);
  if (!needed) return null;
  const look = "vg-row-end group min-h-44 flex-col items-center justify-center gap-2 rounded-2xl border border-border bg-surface-2 p-4 text-center hover:border-accent focus-visible:outline-2 focus-visible:outline-accent";
  const content = <>
    <span className="text-sm text-secondary">{title}</span>
    <span className="text-balance font-semibold text-accent">{label}{' '}
      <ArrowRight aria-hidden="true" className="inline size-4 align-[-3px] motion-safe:transition-transform motion-safe:group-hover:translate-x-0.5" /></span>
  </>;
  return href
    ? <Link href={href} prefetch={false} data-full={full} style={style} className={look}>{content}</Link>
    : <button type="button" onClick={onClick} data-full={full} style={style} className={look}>{content}</button>;
}
