'use client';

// Keep the interactive footer in one shared chunk. Next still renders the links
// in HTML, without serializing each link again in every page's Flight payload.
import FooterYear from "./FooterYear";
import Link from "next/link";
import FadeInSection from "@/components/FadeInSection";
import { SHARED_NAV_DESTINATIONS, SHARED_NAV_LABELS } from "@/lib/shared-nav";

export default function Footer({ initialYear }: { initialYear: number }) {
  return (
    <footer className="border-t border-border bg-surface/50 pb-[calc(var(--bottom-nav-height,56px)+env(safe-area-inset-bottom))] md:pb-0">
      <div className="max-w-[1400px] mx-auto px-4 py-7 sm:py-12">
        <FadeInSection>
          <div className="grid grid-cols-2 gap-x-4 gap-y-6 md:grid-cols-4 lg:gap-8">
            <div className="col-span-2 md:col-span-1">
              <p className="text-lg font-bold">
                <span className="gradient-text">VERDICT</span>
                <span className="text-secondary font-light">.games</span>
              </p>
              <p className="text-sm text-pretty text-secondary mt-2 leading-relaxed">
                Find your next game with clear ratings, reviews and information from multiple sources.
              </p>
            </div>
            <div>
              <h2 className="text-xs font-semibold text-foreground uppercase tracking-wider mb-1 md:mb-3">Browse</h2>
              <ul className="text-sm text-secondary [&_a]:inline-flex [&_a]:min-h-9 [&_a]:items-center md:space-y-2 md:[&_a]:min-h-6">
                <li><Link href="/explore?sort=trending" prefetch={false} className="hover:text-accent transition-colors">Trending</Link></li>
                <li><Link href="/explore?type=recent" prefetch={false} className="hover:text-accent transition-colors">New Releases</Link></li>
                <li><Link href="/explore?type=best-of-year" prefetch={false} className="hover:text-accent transition-colors">Coming Soon</Link></li>
                <li><Link href="/explore?type=all-time&sort=rating" prefetch={false} className="hover:text-accent transition-colors">Top Rated</Link></li>
                <li><Link href="/explore?type=genre" prefetch={false} className="hover:text-accent transition-colors">Genres</Link></li>
                <li><Link href={SHARED_NAV_DESTINATIONS.deals} prefetch={false} className="hover:text-accent transition-colors">{SHARED_NAV_LABELS.deals}</Link></li>
                <li><Link href={SHARED_NAV_DESTINATIONS.freeToPlay} prefetch={false} className="hover:text-accent transition-colors">{SHARED_NAV_LABELS.freeToPlay}</Link></li>
                {process.env.NEXT_PUBLIC_VERDICT_CHARTS === '1' && (
                <li><Link href="/developers" prefetch={false} className="hover:text-accent transition-colors">Game developers</Link></li>
                )}
                <li><Link href="/calendar" prefetch={false} className="hover:text-accent transition-colors">Releases and events</Link></li>
              </ul>
            </div>
            <div>
              <h2 className="text-xs font-semibold text-foreground uppercase tracking-wider mb-1 md:mb-3">About</h2>
              <ul className="text-sm text-secondary [&_a]:inline-flex [&_a]:min-h-9 [&_a]:items-center md:space-y-2 md:[&_a]:min-h-6">
                <li><Link href="/about" prefetch={false} className="hover:text-accent transition-colors">About Us</Link></li>
                <li><Link href="/reviews" prefetch={false} className="hover:text-accent transition-colors">Reviews</Link></li>
                <li><Link href="/compare" prefetch={false} className="hover:text-accent transition-colors">Compare Games</Link></li>
                <li><Link href="/privacy" prefetch={false} className="hover:text-accent transition-colors">Privacy Policy</Link></li>
                <li><Link href="/terms" prefetch={false} className="hover:text-accent transition-colors">Terms of Service</Link></li>
              </ul>
            </div>
            <div className="col-span-2 md:col-span-1">
              <h2 className="text-xs font-semibold text-foreground uppercase tracking-wider mb-1 md:mb-3">Platforms</h2>
              <ul className="grid grid-cols-2 gap-x-4 gap-y-1 text-balance md:block text-sm text-secondary [&_a]:inline-flex [&_a]:min-h-9 [&_a]:items-center md:space-y-2 md:[&_a]:min-h-6">
                <li><Link href="/search?platform=PC" prefetch={false} className="hover:text-accent transition-colors">PC</Link></li>
                <li><Link href="/search?platform=PlayStation+5" prefetch={false} className="hover:text-accent transition-colors">PlayStation family</Link></li>
                <li><Link href="/search?platform=Xbox+Series+X%7CS" prefetch={false} className="hover:text-accent transition-colors">Xbox family</Link></li>
                <li><Link href="/search?platform=Nintendo+Switch" prefetch={false} className="hover:text-accent transition-colors">Nintendo Switch family</Link></li>
                <li><Link href="/search?platform=Nintendo+Switch+2" prefetch={false} className="hover:text-accent transition-colors">Nintendo Switch 2</Link></li>
                <li><Link href="/search?platform=Android" prefetch={false} className="hover:text-accent transition-colors">Android</Link></li>
                <li><Link href="/explore?type=all-time&platform=PlayStation+5" prefetch={false} className="hover:text-accent transition-colors">PlayStation 5 in the Top 250</Link></li>
                <li><Link href="/explore?type=all-time&platform=Xbox+Series+X%7CS" prefetch={false} className="hover:text-accent transition-colors">Xbox Series X|S in the Top 250</Link></li>
              </ul>
            </div>
          </div>
          <div className="mt-6 pt-5 border-t border-border flex flex-col sm:flex-row items-center justify-between gap-4">
            <p className="text-xs leading-relaxed text-secondary">
              &copy; <FooterYear initial={initialYear} /> verdict.games &mdash; Data from <a href="https://rawg.io" className="underline hover:text-foreground">RAWG</a>, <a href="https://store.steampowered.com" className="underline hover:text-foreground">Steam</a>, <a href="https://www.igdb.com" className="underline hover:text-foreground">IGDB</a>, CheapShark, Wikipedia &amp; GX Corner.
              <span className="mt-3 block text-sm">
                Made by <a href="https://yogeshv.me" className="font-medium text-secondary underline underline-offset-2 hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">Yogesh Vadivel</a>
              </span>
            </p>
            <p className="text-xs leading-relaxed text-secondary pr-12">
              All game titles, trademarks, and copyrights belong to their respective owners.
            </p>
          </div>
        </FadeInSection>
      </div>
    </footer>
  );
}
