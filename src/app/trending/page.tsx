import { permanentRedirect } from 'next/navigation';

export default function TrendingPage() {
  permanentRedirect('/search?sort=trending&activity=popular');
}
