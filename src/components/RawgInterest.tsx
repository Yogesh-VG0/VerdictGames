import { BookmarkPlus, Heart } from "lucide-react";
import { cn, formatNumber } from "@/lib/utils";

export default function RawgInterest({ added, toplay, primary, className }: { added: number; toplay: number; primary?: "added" | "toplay"; className?: string }) {
  if (!(added > 0 || toplay > 0)) return null;
  const want = primary === 'toplay' || (!primary && !added);
  const value = want ? toplay : added;
  if (!(value > 0)) return null;
  const Icon = want ? Heart : BookmarkPlus;
  return <p className={cn("flex flex-wrap items-center gap-1.5 py-2 text-xs text-secondary", className)}
    title={value.toLocaleString('en-US') + (want ? ' RAWG members want to play' : ' RAWG library additions')}>
    <Icon size={15} aria-hidden="true" className="text-accent" />
    <strong className="tabular-nums text-foreground">{formatNumber(value)}</strong>
    <span className="sr-only">RAWG members</span>{want ? 'want to play' : 'added'}
  </p>;
}
