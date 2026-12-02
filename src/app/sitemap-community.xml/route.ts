import { connection } from 'next/server';
import { serializeSitemap } from '@/lib/seo/sitemap';
import { loadCommunitySitemap } from '@/lib/services/sitemap';

export const maxDuration = 15;

export async function GET() {
  await connection();
  const noStore = { 'Cache-Control': 'no-store', 'CDN-Cache-Control': 'no-store' };
  try {
    const { listPages, profilePages } = await loadCommunitySitemap();
    return new Response(serializeSitemap([...listPages, ...profilePages]), {
      headers: { ...noStore, 'Content-Type': 'application/xml; charset=utf-8' },
    });
  } catch {
    return new Response('Community sitemap temporarily unavailable. Please retry.', {
      status: 503,
      headers: { ...noStore, 'Retry-After': '60', 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}
