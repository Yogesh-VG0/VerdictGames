import { newsPublisher } from '@/components/newsPublisher';
import type { GXNewsItem } from '@/lib/types';

export const NEWS_PAGE_SIZE = 12;

export function newsPage(articles: GXNewsItem[], search: string) {
  const params = new URLSearchParams(search);
  const requested = Number(params.get('page'));
  const source = params.get('source');
  const bySource = new Map<string, GXNewsItem[]>();
  for (const article of articles) {
    const name = newsPublisher(article.publisherName, article.url);
    if (!bySource.has(name)) bySource.set(name, []);
    bySource.get(name)!.push(article);
  }
  const selected = source && bySource.has(source) ? source : 'All';
  const filtered = selected === 'All' ? articles : bySource.get(selected)!;
  const total = filtered.length;
  const pages = Math.ceil(total / NEWS_PAGE_SIZE);
  const page = requested > 0 && Number.isSafeInteger(requested) ? Math.min(requested, pages || 1) : 1;
  const start = (page - 1) * NEWS_PAGE_SIZE;
  const items = filtered.slice(start, start + NEWS_PAGE_SIZE);
  return { publishers: [...bySource.keys()].sort(), selected, page, pages, total, start, items };
}

export function newsHref(source: string, page: number) {
  const params = new URLSearchParams();
  if (source !== 'All') params.set('source', source);
  if (page > 1) params.set('page', String(page));
  return params.size ? '/news?' + params : '/news';
}
