import { canonicalStudioSlug, listedStudioName, matchesStudioName, studioDisplayName } from '@/lib/utils/studio-display.mjs';
import { slugify } from '@/lib/utils/slugify';
import { developerHubCredits } from '@/lib/utils/reviewed-game-metadata.mjs';
import { GAME_DETAIL_SLUG_REDIRECTS } from '@/lib/utils/game-slug-redirects.mjs';
import { isPublicContentAllowed } from '@/lib/utils/public-safety.mjs';

type StudioSource = Parameters<typeof isPublicContentAllowed>[0] & {
  id: string;
  slug: string;
  cover_image?: string | null;
  review_count?: number | null;
  developer?: string | null;
};

export type StudioEntry = { name: string; slug: string; count: number; sample: string; highlights?: string[] };

// Call only on a complete admission-checked snapshot. Use the same reviewed
// primary and co-developer credits as the public sitemap. A slug collision
// is insufficient evidence that two company names refer to the same studio.
export function buildStudioDirectory(rows: StudioSource[], includeCovers=false) {
  const highlights=new Map<string,{slug:string;reviews:number}[]>();
  const studios = new Map<string, StudioEntry>();
  const collisions = new Set<string>();
  const samples = new Map<string, number>();
  for (const row of rows) {
    if (!row.title || !row.cover_image || !/^[a-z0-9-]{1,100}$/.test(row.slug) ||
      Object.hasOwn(GAME_DETAIL_SLUG_REDIRECTS, row.slug) || !isPublicContentAllowed(row)) continue;
    const credited = new Set<string>();
    for (const credit of developerHubCredits(row)) {
      const name = studioDisplayName(credit);
      if (!listedStudioName(name)) continue;
      const slug = canonicalStudioSlug(slugify(name));
      const existing = studios.get(slug);
      if (existing && existing.name.toLowerCase() !== name.toLowerCase()) collisions.add(slug);
      if (credited.has(slug)) continue;
      credited.add(slug);
      const reviews = row.review_count ?? 0;
      if (!existing) studios.set(slug, { name, slug, count: 1, sample: row.title });
      else {
        existing.count++;
        if (reviews > (samples.get(slug) ?? 0)) existing.sample = row.title;
      }
      if(includeCovers) {
        const best=highlights.get(slug)??[];
        best.push({slug:row.slug,reviews});
        best.sort((a,b)=>b.reviews-a.reviews||a.slug.localeCompare(b.slug));
        highlights.set(slug,best.slice(0,3));
      }
      samples.set(slug, Math.max(reviews, samples.get(slug) ?? 0));
    }
  }
  if(includeCovers) for(const [slug,studio] of studios)
    studio.highlights=highlights.get(slug)?.map(x=>x.slug);
  return Array.from(studios.values()).filter(studio => !collisions.has(studio.slug));
}

export const studioPageSize = 36;
export function studioPage(studios: StudioEntry[], params: Record<string, string | string[] | undefined>) {
  const q = typeof params.q === 'string' ? params.q.trim().slice(0, 120) : '';
  const sort = params.sort === 'name' ? 'name' : 'count';
  const query = q.normalize('NFC').toLowerCase();
  const matches = studios.filter(({ name }) => matchesStudioName(name, query));
  const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
  matches.sort((a, b) => (sort === 'count' ? b.count - a.count : 0) ||
    collator.compare(a.name, b.name) || a.slug.localeCompare(b.slug, 'en'));
  const pages = Math.max(1, Math.ceil(matches.length / studioPageSize));
  const page = typeof params.page === 'string' && /^[1-9]\d{0,3}$/.test(params.page)
    ? Math.min(pages, Number(params.page)) : 1;
  const start = (page - 1) * studioPageSize;
  function href(target: number) {
    const search = new URLSearchParams();
    if (q) search.set('q', q);
    if (sort === 'name') search.set('sort', sort);
    if (target > 1) search.set('page', String(target));
    return '/developers' + (search.size ? '?' + search.toString() : '');
  }
  return { q, sort, total: matches.length, page, pages, entries: matches.slice(start, start + studioPageSize), href };
}
