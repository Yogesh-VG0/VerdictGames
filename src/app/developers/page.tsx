import GradientText from "@/components/ui/GradientText";
import { studioCovers, studioLogos } from '@/lib/services/studio-art';
import { StudioLogo } from '@/components/StudioLogo';
import CatalogueCardArtwork from '@/components/CatalogueCardArtwork';
﻿import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect, unstable_rethrow } from 'next/navigation';
import { SITE_URL } from '@/lib/seo';
import { publicStudioDirectory } from '@/lib/services/public-discovery';
import { studioPage } from '@/lib/services/studio-directory';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };
export const maxDuration = 60;
export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const params = await searchParams;
  return {
    title: 'Game developers',
    description: 'Find studios by name or browse their credited games on Verdict Games.',
    alternates: { canonical: SITE_URL + '/developers' },
    robots: { index: !Object.keys(params).length, follow: true },
  };
}

export default async function DevelopersPage({ searchParams }: Props) {
  if (process.env.NEXT_PUBLIC_VERDICT_CHARTS !== '1') notFound();
  const params = await searchParams;
  const studios = await publicStudioDirectory().catch(error => {
    unstable_rethrow(error);
    // App Router pages cannot set response status. Only on a failed read,
    // use a non-cacheable route handler to return 503 with Retry-After.
    redirect('/developers/directory/unavailable');
  });
  const { q, sort, total, page, pages, entries, href } = studioPage(studios, params);
  const [logos,covers]=await Promise.all([studioLogos(entries.map(entry=>entry.name)),studioCovers(entries)]);
  return (
    <div className="mx-auto max-w-[1400px] space-y-4 px-4 py-4 sm:px-6 sm:py-10">
      <header className="space-y-2">
        <Link href="/explore" prefetch={false} className="inline-flex min-h-11 items-center text-sm font-medium text-accent hover:underline">Explore games</Link>
        <h1 className="text-2xl font-bold text-foreground sm:text-3xl"><GradientText text="Game developers" gradient="var(--rail-recommended)"/></h1>
        <p className="text-sm leading-relaxed text-secondary">
          Find a studio to explore its games, platforms and scores.
        </p>
      </header>
      <form key={JSON.stringify([q, sort])} role="search" action="/developers" method="get"
        className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
        <label className="col-span-full grid min-w-0 gap-1 text-sm text-secondary sm:col-span-1">
          Studio name
          <input type="search" name="q" defaultValue={q} maxLength={120} placeholder="Search developers"
            className="min-h-11 min-w-0 rounded-xl border border-control-border bg-background px-3 text-base text-foreground" />
        </label>
        <label className="grid min-w-0 gap-1 text-sm text-secondary">
          Sort by
          <select name="sort" defaultValue={sort} className="vg-select min-h-11 min-w-0 w-full text-foreground">
            <option value="count">Most credited games</option>
            <option value="name">Name A–Z</option>
          </select>
        </label>
        <button type="submit" className="min-h-11 rounded-xl bg-accent px-5 font-semibold text-accent-foreground">Search</button>
      </form>
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-secondary">
        <span>{total.toLocaleString('en-US')} {total === 1 ? 'studio' : 'studios'}</span>
        {(q || sort === 'name' || page !== 1) && <Link href="/developers" prefetch={false} className="text-accent hover:underline">Reset search</Link>}
      </div>
      {entries.length ? (
        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {entries.map((studio, index) => (
            <li key={studio.slug} className="min-w-0">
              <Link href={'/developers/' + studio.slug} prefetch={false}
                className="group block h-full space-y-4 rounded-2xl border border-border bg-surface p-4 hover:border-accent/60 focus-visible:outline-accent">
                <div className="flex items-center gap-3">
                  <StudioLogo name={studio.name} logo={logos.get(studio.name.toLowerCase())}/>
                  <div className="min-w-0"><h2 className="break-words font-semibold group-hover:text-accent">{studio.name}</h2>
                    <p className="text-sm text-secondary">{studio.count} {studio.count===1?'game':'games'}</p></div>
                </div>
                {studio.highlights?.some(slug=>covers.has(slug)) ? <div className="grid grid-cols-3 gap-2">
                  {studio.highlights.map(slug=>{
                    const game=covers.get(slug);
                    return game?<div key={slug} className="overflow-hidden rounded-lg" title={game.title}>
                      <CatalogueCardArtwork layout="portrait" image={game.cover_image} wideArt={game.header_image} title={game.title} priority={index === 0} belowHero={index > 0} sizes="108px" />
                    </div>:null;
                  })}
                </div>:<p className="truncate text-sm text-secondary">{studio.sample}</p>}
              </Link>
            </li>
          ))}
        </ul>
      ) : <p className="text-secondary">No matching studios. Try part of the developer’s name.</p>}
      {pages > 1 && (
        <nav aria-label="Developer pages" className="flex items-center justify-center gap-4 text-sm text-secondary">
          {page > 1 && <Link prefetch={false} href={href(page - 1)} className="inline-flex min-h-11 min-w-11 items-center justify-center font-medium text-accent hover:underline">Previous</Link>}
          <span>Page {page} of {pages}</span>
          {page < pages && <Link prefetch={false} href={href(page + 1)} className="inline-flex min-h-11 min-w-11 items-center justify-center font-medium text-accent hover:underline">Next</Link>}
        </nav>
      )}
    </div>
  );
}
