"use client";

import { useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { readPCPrices } from '@/lib/services/pc-prices';

const subscribe = () => () => {};
const onClient = () => true;
const onServer = () => false;

type Quote = NonNullable<Awaited<ReturnType<typeof readPCPrices>>>;

export default function PCPriceCheck({ slug, app }: { slug: string; app: number }) {
  const interactive = useSyncExternalStore(subscribe, onClient, onServer);
  const query = useQuery({
    queryKey: ['pc-price', slug, app],
    enabled: false, retry: false, staleTime: 15 * 60_000, gcTime: 0,
    queryFn: async ({ signal }): Promise<Quote | null> => {
      const response = await fetch('/api/games/' + encodeURIComponent(slug) + '/deals', { signal, credentials: 'omit' });
      if (!response.ok) throw new Error('Price check failed');
      const { data } = await response.json();
      return data?.steamAppId === app && data?.offer && data.priceCurrency === 'USD' ? data : null;
    },
  });
  const quote = query.data;
  return (
    <div className="space-y-2 border-t border-border pt-3 text-sm" aria-live="polite">
      {quote ? <>
        <a className="flex min-h-11 items-center justify-between gap-2 font-semibold text-accent hover:underline"
          href={quote.offer.dealUrl} target="_blank" rel="noopener noreferrer">
          <span>{quote.offer.store} · US price<span className="sr-only"> (opens in a new tab)</span></span>
          <span>{quote.offer.price}</span>
        </a>
        <p className="text-xs text-secondary">CheapShark · USD
          {quote.priceLowest != null && quote.lowestDay && <> · Lowest tracked ${(quote.priceLowest / 100).toFixed(2)} on {quote.lowestDay}</>}
        </p>
      </> : query.data === null ? <p className="text-secondary">No verified US price available.</p> :
        <button type="button" disabled={!interactive || query.isFetching} className="min-h-11 font-medium text-accent hover:underline"
          onClick={() => void query.refetch()}>
          {query.isFetching ? 'Checking prices…' : query.isError ? 'Retry US price check' : 'Check US prices on CheapShark'}
        </button>}
    </div>
  );
}
