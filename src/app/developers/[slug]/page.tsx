import { studioBuildParams } from '@/lib/services/developers';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import DeveloperClientPage from '@/components/DeveloperClientPage';
import { DEVELOPER_PAGE_REVALIDATE_SECONDS, loadDeveloperHub } from '@/lib/services/developers';
import { SITE_URL, buildSocialMetadata } from '@/lib/seo';
// Only the public document uses the six-hour budget. API observation
// freshness, negative lookups and visibility admission remain independent.
export const revalidate = 21600;
if (DEVELOPER_PAGE_REVALIDATE_SECONDS !== revalidate) throw new Error('Developer page and data cache intervals must agree.');
export const maxDuration = 30;
export function generateStaticParams() { return studioBuildParams(); }
type Props = { params: Promise<{ slug: string }> };
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const hub = await loadDeveloperHub(slug, true);
  if (!hub) return { title: 'Developer Not Found', robots: { index: false, follow: true } };
  const title = hub.name + ' | Developer Hub';
  const description = 'Browse ' + hub.gameCount + ' games by ' + hub.name + ', with verdict scores, reviews and platforms.';
  const url = SITE_URL + '/developers/' + slug;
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
  return <DeveloperClientPage slug={slug} initialHub={{ name, gameCount, averageScore, games }} />;
}
