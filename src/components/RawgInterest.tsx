import { BookmarkPlus, ChevronDown, Heart } from "lucide-react";
import { cn, formatNumber } from "@/lib/utils";

export default function RawgInterest({ added, toplay, primary, className }: { added: number; toplay: number; primary?: "added" | "toplay"; className?: string }) {
  if (!(added > 0 || toplay > 0)) return null;
  return <details className={cn("relative group/interest text-xs text-secondary", className)}>
    <summary className="flex min-h-10 flex-wrap cursor-pointer list-none items-center gap-x-2 gap-y-1 rounded-md px-1 focus-visible:outline-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
      {added > 0 && (primary !== "toplay" || !toplay) && <span className="inline-flex items-center gap-1 tabular-nums" title="RAWG users who added this game to their libraries">
        <BookmarkPlus size={14} aria-hidden="true" />{formatNumber(added)}{primary && <span aria-hidden="true">added</span>}<span className="sr-only"> RAWG library additions</span>
      </span>}
      {toplay > 0 && (primary !== "added" || !added) && <span className="inline-flex items-center gap-1 tabular-nums" title="RAWG users who marked this game as want to play">
        <Heart size={14} aria-hidden="true" />{formatNumber(toplay)}{primary && <span aria-hidden="true">want to play</span>}<span className="sr-only"> RAWG want to play</span>
      </span>}
      <ChevronDown size={13} className="ml-auto group-open/interest:rotate-180" aria-hidden="true" />
    </summary>
    <ul className="space-y-1 px-1 pb-2 leading-snug">
      {added > 0 && <li>{added.toLocaleString('en-US')} RAWG users added this game to their libraries.</li>}
      {toplay > 0 && <li>{toplay.toLocaleString('en-US')} RAWG users marked it as want to play.</li>}
    </ul>
  </details>;
}
