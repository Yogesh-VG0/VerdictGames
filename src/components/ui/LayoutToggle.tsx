import { LayoutGrid, List } from "lucide-react";
import { cn } from "@/lib/utils";

export default function LayoutToggle({ compact, onChange, className }: {
  compact: boolean; onChange: (list: boolean) => void; className?: string;
}) {
  return (
    <div role="group" aria-label="Results layout" className={cn("flex w-fit shrink-0 justify-self-start rounded-xl border border-control-border", className)}>
      <button type="button" aria-label={compact ? "Grid" : "List"} title={compact ? "Grid" : "List"}
        onClick={() => onChange(!compact)}
        className="grid h-[2.625rem] w-11 place-items-center rounded-[.7rem] text-secondary hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent min-[430px]:hidden">
        {compact ? <LayoutGrid size={18} aria-hidden="true" /> : <List size={18} aria-hidden="true" />}
      </button>
      {([["Grid", LayoutGrid], ["List", List]] as const).map(([label, Icon], index) => (
        <button key={label} type="button" aria-label={label} title={label} aria-pressed={compact === Boolean(index)}
          onClick={() => onChange(Boolean(index))}
          className="grid h-[2.625rem] w-11 place-items-center rounded-[.7rem] text-secondary hover:text-foreground aria-pressed:bg-surface-2 aria-pressed:text-accent focus-visible:outline-2 focus-visible:outline-accent max-[430px]:hidden">
          <Icon size={18} aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}
