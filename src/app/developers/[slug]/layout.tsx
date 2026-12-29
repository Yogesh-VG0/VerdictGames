import { notFound } from 'next/navigation';
import { withdrawnCatalogueFallback } from '@/lib/catalogue-withdrawal-fallback';

// Resolve before the page's loading boundary can stream a successful response.
export default async function PublicDetailLayout({ children, params }: {
  children: React.ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  if (withdrawnCatalogueFallback('/developers/' + slug)) notFound();
  return children;
}
