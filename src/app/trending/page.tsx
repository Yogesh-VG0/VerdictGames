import { permanentRedirect } from 'next/navigation';

export default function TrendingPage() {
  permanentRedirect('/explore?sort=trending&activity=popular');
}
