'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { useAuthUser } from '@/hooks/useAuth';
import { rememberGameLinkScroll } from '@/components/GameLinkScroll';

export default function CatalogueCardDestination({ href, className, prefetch = false, children }: {
  href?: string | null;
  className?: string;
  prefetch?: boolean;
  children: ReactNode;
}) {
  const user = useAuthUser();
  if (!href) return <div className={className}>{children}</div>;
  if (href.startsWith('https://')) {
    return <a href={href} className={className} target="_blank" rel="noopener noreferrer">
      {children}<span className="sr-only"> Open official page in a new tab</span>
    </a>;
  }
  // Certified game documents are served as HTML. A Next.js flight request
  // to this URL can receive HTML and trigger a second, document request.
  // Authenticated requests stay on the incumbent and receive valid Flight data.
  if (!user && /^\/game\/[a-z0-9-]{1,100}$/.test(href)) {
    return <a href={href} className={className} onClick={rememberGameLinkScroll}>{children}</a>;
  }
  return <Link href={href} className={className} prefetch={prefetch}>{children}</Link>;
}
