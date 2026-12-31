type StoreDeal = { storeName?: string | null };

export function dealStores(deals: readonly StoreDeal[]) {
  return [...new Set(deals.flatMap(({ storeName }) => storeName ? [storeName] : []))].sort();
}

export function dealsForStore<T extends StoreDeal>(deals: readonly T[], store: string) {
  return store === 'All' ? deals : deals.filter(deal => deal.storeName === store);
}
