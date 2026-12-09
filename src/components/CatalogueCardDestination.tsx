import Link from 'next/link';
import type { ReactNode } from 'react';

export default function CatalogueCardDestination({ href, className, prefetch = false, children }: {
  href?: string | null;
  className?: string;
  prefetch?: boolean;
  children: ReactNode;
}) {
  if (!href) return <div className={className}>{children}</div>;
  if (href.startsWith('https://')) {
    return <a href={href} className={className} target="_blank" rel="noopener noreferrer">
      {children}<span className="sr-only"> Open official page in a new tab</span>
    </a>;
  }
  // Certified game documents are served as HTML. A Next.js flight request
  // to this URL can receive HTML and trigger a second, document request.
  if (/^\/game\/[a-z0-9-]{1,100}$/.test(href)) {
    return <a href={href} className={className}>{children}</a>;
  }
  return <Link href={href} className={className} prefetch={prefetch}>{children}</Link>;
}
