import { studioLogos } from '@/lib/services/studio-art';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import DeveloperClientPage from '@/components/DeveloperClientPage';
import { loadDeveloperHub } from '@/lib/services/developers';
import { SITE_URL, buildSocialMetadata } from '@/lib/seo';
// Most catalogue URLs are visited once. Render the public document on
// request and reuse the loader's cached data across metadata and page reads.
export const revalidate = 0;
export const maxDuration = 30;

type Props = { params: Promise<{ slug: string }> };
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const hub = await loadDeveloperHub(slug, true);
  if (!hub) return { title: 'Developer Not Found', robots: { index: false, follow: true } };
  const title = hub.name + ' | Developer Hub';
  const description = hub.gameCount === 1
    ? `Explore ${hub.games[0].title} by ${hub.name} on Verdict Games.`
    : `Browse ${hub.gameCount} games by ${hub.name}, with Verdict scores, reviews and platforms.`;
  const url = SITE_URL + '/developers/' + hub.slug;
  return { title, description, alternates: { canonical: url }, ...buildSocialMetadata({ title, description, url }) };
}
export default async function DeveloperPage({ params }: Props) {
  const { slug } = await params;
  const hub = await loadDeveloperHub(slug, true);
  if (!hub) notFound();
  const { name, gameCount, averageScore } = hub;
  const games = hub.games.map(game => {
    const { id, slug, title, coverImage, platforms, genres, releaseDate, releaseDateTba,
      score, verdictLabel, confidence, scoreSource, isProvisional, releaseStatus, releaseTiming,
      rawgId, isPreview, trendingReason } = game;
    return { id, slug, title, coverImage, platforms, genres, releaseDate, releaseDateTba,
      score, verdictLabel, confidence, scoreSource, isProvisional, releaseStatus, releaseTiming,
      rawgId, isPreview, trendingReason };
  });
  const logos=await studioLogos([name]);
  return <DeveloperClientPage logo={logos.get(name.toLowerCase())} initialHub={{ name, gameCount, averageScore, games }} />;
}
