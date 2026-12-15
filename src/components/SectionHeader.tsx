import Link from "next/link";
import { cn } from "@/lib/utils";
import type { ReactNode } from "react";
import GradientText from "@/components/ui/GradientText";

interface SectionHeaderProps {
  title: string;
  href?: string;
  linkLabel?: string;
  icon?: ReactNode;
  subtitle?: string;
  className?: string;
  gradient?: string;
  headingTag?: "h1" | "h2" | "h3";
}

export default function SectionHeader({
  title,
  href,
  linkLabel = "View all",
  icon,
  subtitle,
  className,
  gradient,
  headingTag = "h2",
}: SectionHeaderProps) {
  const HeadingTag = headingTag;
  const isPageHeading = headingTag === "h1";

  return (
    <div className={cn("mb-4 sm:mb-8", className)}>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 sm:flex sm:items-start sm:justify-between">
        <HeadingTag
          className={cn(
            "min-w-0 text-balance font-bold text-foreground flex items-center gap-1.5 sm:gap-2.5 tracking-tight",
            isPageHeading
              ? "text-3xl sm:text-4xl"
              : headingTag === "h3"
                ? "text-lg md:text-xl"
                : "text-lg min-[360px]:text-xl md:text-2xl"
          )}
        >
          {icon && <span className="text-accent opacity-80 shrink-0 flex items-center">{icon}</span>}
          {gradient ? (
            <GradientText text={title} gradient={gradient} className="min-w-0 font-bold" />
          ) : (
            title
          )}
        </HeadingTag>
        {href && (
          <Link
            href={href}
            prefetch={false}
            aria-label={linkLabel === "View all" ? "View all " + title : undefined}
            className="justify-self-end -my-2 min-h-11 sm:my-0 sm:min-h-0 sm:self-start text-xs text-accent hover:text-accent-hover font-semibold transition-colors flex items-center gap-1.5 shrink-0 whitespace-nowrap sm:pt-1"
          >
            {linkLabel}
            <svg aria-hidden="true" className="w-3.5 h-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 3l5 5-5 5" /></svg>
          </Link>
        )}
      </div>
      {subtitle && (
        <p className={cn("text-secondary text-pretty mt-1.5", isPageHeading ? "text-sm sm:text-base max-w-2xl" : "text-sm")}>
          {subtitle}
        </p>
      )}
    </div>
  );
}
