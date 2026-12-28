"use client";

import { useRef, useState, useEffect } from "react";
import { cn } from "@/lib/utils";

interface LazySectionProps {
  children: React.ReactNode;
  className?: string;
  fallback?: React.ReactNode;
  minHeight?: string;
  rootMargin?: string;
}

export default function LazySection({
  children,
  className,
  fallback,
  rootMargin = "200px",
  minHeight = "200px",
}: LazySectionProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    if (!window.IntersectionObserver) {
      const task = requestAnimationFrame(() => setIsVisible(true));
      return () => cancelAnimationFrame(task);
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setIsVisible(true);
      },
      { rootMargin }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [rootMargin]);

  const defaultFallback = (
    <div
      className="rounded-3xl border border-border bg-gradient-to-br from-surface via-surface-2 to-accent/5"
      style={{ minHeight }}
    />
  );

  return (
    <div ref={ref} className={cn(className)}>
      {isVisible ? children : fallback ?? defaultFallback}
    </div>
  );
}
