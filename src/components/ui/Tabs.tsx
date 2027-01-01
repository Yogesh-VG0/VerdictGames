"use client";

import { useId } from "react";
import { m as motion, useReducedMotion } from "framer-motion";
import { cn } from "@/lib/utils";

interface Tab {
  id: string;
  label: string;
  content: React.ReactNode;
}

interface TabsProps {
  tabs: Tab[];
  active: string;
  onChange: (id: string) => void;
  label: string;
  className?: string;
}

export default function Tabs({ tabs, active, onChange, label, className }: TabsProps) {
  const prefix = useId();
  const reducedMotion = useReducedMotion();

  return (
    <div className={className}>
      {/* Tab headers */}
      <div
        className="flex gap-1 border-b border-border overflow-x-auto no-scrollbar"
        role="tablist"
        aria-label={label}
      >
        {tabs.map((tab, index) => {
          const isActive = tab.id === active;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`${prefix}-tab-${tab.id}`}
              aria-controls={`${prefix}-panel-${tab.id}`}
              tabIndex={isActive ? 0 : -1}
              onKeyDown={event => {
                const last = tabs.length - 1;
                const target = event.key === "Home" ? 0 : event.key === "End" ? last :
                  event.key === "ArrowLeft" ? (index || tabs.length) - 1 :
                  event.key === "ArrowRight" ? (index + 1) % tabs.length : null;
                if (target === null) return;
                event.preventDefault();
                document.getElementById(`${prefix}-tab-${tabs[target].id}`)?.focus();
              }}
              aria-selected={isActive}
              onClick={() => onChange(tab.id)}
              className={cn(
                "relative focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent px-4 py-3 text-sm font-medium whitespace-nowrap transition-colors",
                isActive
                  ? "text-accent"
                  : "text-secondary hover:text-foreground"
              )}
            >
              {tab.label}
              {isActive && (
                <motion.div
                  layoutId={reducedMotion ? undefined : `${prefix}-indicator`}
                  className="absolute bottom-0 left-0 right-0 h-[2px] bg-accent"
                  transition={{ type: "spring", stiffness: 500, damping: 35 }}
                />
              )}
            </button>
          );
        })}
      </div>

      {tabs.map(tab => (
        <div
          key={tab.id}
          id={`${prefix}-panel-${tab.id}`}
          role="tabpanel"
          aria-labelledby={`${prefix}-tab-${tab.id}`}
          hidden={active !== tab.id}
          tabIndex={0}
          className="pt-4"
        >
          {active === tab.id && tab.content}
        </div>
      ))}
    </div>
  );
}
