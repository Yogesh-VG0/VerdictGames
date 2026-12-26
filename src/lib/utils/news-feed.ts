import { newsPublisher } from '@/components/newsPublisher';
import type { GXNewsItem } from '@/lib/types';
import type { GXNewsArticle } from '@/lib/external/gxcorner';
import { isRelevantGamingHeadline, selectGamingNews } from './news-relevance';

function articleLink(value: unknown): URL | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.pathname === '/' ||
        !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) || /\.(?:local|internal|localhost)$/i.test(url.hostname)) return null;
    return url;
  } catch { return null; }
}

function artwork(value: unknown) {
  const link = articleLink(value);
  return link?.hostname === 'assets.news.gxcorner.games' ? link.href : '';
}

export function publicNews(raw: GXNewsArticle[]) {
  return cleanNews(raw.slice(0, 100).filter(Boolean).map(a => ({
    id: a.article_id, title: a.title, image: a.image, url: a.real_url || a.display_url,
    publisherName: a.publisher_name, publisherFavicon: a.publisher_favicon, related: a.related,
  })));
}

function keywords(input: string) {
  return new Set(input.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[a-z0-9]{3,}/g)
    ?.filter(word => !/^(the|and|this|for|you|how|why|with|what|games?|best|new|now|from|about|ranked|review|gaming|news|guide|update|release|date|trailer|revealed|announced|season|all|are|can|your|its|202\d)$/.test(word)));
}

// GX related links are recommendations. A shared publisher, category or the
// word "games" cannot establish that another outlet covered this story.
function coverage(story: GXNewsItem, origin: URL) {
  const words = keywords(story.title);
  const publishers = new Set([story.publisherName.toLowerCase()]);
  const related: NonNullable<GXNewsItem['related']> = [];
  for (const item of Array.isArray(story.related) ? story.related.slice(0, 8) : []) {
    const link = articleLink(item?.url);
    if (!link || typeof item.name !== 'string' || !item.name.trim() ||
        link.hostname.replace(/^www\./, '') === origin.hostname.replace(/^www\./, '')) continue;
    const name = newsPublisher(item.name.trim(), link.href);
    if (publishers.has(name.toLowerCase())) continue;
    const slug = link.pathname.split('/').filter(Boolean).pop()?.replace(/[-_]/g, ' ') ?? '';
    if (!isRelevantGamingHeadline(slug, link.href) ||
        [...keywords(slug)].filter(w => words.has(w)).length < 2) continue;
    publishers.add(name.toLowerCase());
    related.push({ name, url: link.href, icon: '' });
    if (related.length === 2) break;
  }
  return related;
}

// The upstream locale is a hint. Reject clearly conflicting language signals,
// while retaining short titles (e.g. "Hades II review") without English stopwords.
export function matchesNewsLocale(title: string, url: URL) {
  const letters = title.match(/\p{L}/gu)?.length ?? 0;
  const latin = title.match(/\p{Script=Latin}/gu)?.length ?? 0;
  if (letters < 3 || latin * 5 < letters * 4) return false;
  if (/^\/(?:de|es|fr|it|pl|pt|pt-br|tr|ru|ja|zh)(?:\/|$)/i.test(url.pathname)) return false;
  const foreign = title.toLowerCase().match(/\b(?:und|das|der|mit|auf|für|ein|ist|une|les|des|dans|avec|pour|sur|que|los|las|para|del|juego|uma|jogo|con|per|della|gli)\b/gu);
  return (foreign?.length ?? 0) < 2;
}

export function cleanNews(items: GXNewsItem[]) {
  const articles: GXNewsItem[] = [];
  for (const item of items.slice(0, 200)) {
    const url = articleLink(item?.url);
    if (!url || !Number.isSafeInteger(item.id) || typeof item.title !== 'string' || !item.title.trim() ||
        item.title.length > 400 || typeof item.publisherName !== 'string' || !item.publisherName.trim() ||
        item.publisherName.length > 100 || !matchesNewsLocale(item.title, url)) continue;
    const image = artwork(item.image);
    const name = newsPublisher(item.publisherName.trim(), url.href);
    const article = { id: item.id, title: item.title.trim(), url: url.href, image, publisherName: name,
      publisherFavicon: artwork(item.publisherFavicon), related: item.related };
    articles.push({ ...article, related: coverage(article, url) });
  }
  const unique = selectGamingNews(articles);
  const main = new Set(unique.map(article => article.url.split(/[?#]/)[0].replace(/\/$/, '')));
  const seen = new Set<number>();
  return unique.filter(article => {
    if (seen.has(article.id)) return false;
    seen.add(article.id);
    article.related = article.related?.filter(link => !main.has(link.url.split(/[?#]/)[0].replace(/\/$/, '')));
    return true;
  });
}
