export function steamListingIds(stores, links) {
  const ids = new Set();
  for (const entry of [...(links ?? []), ...(stores ?? [])]) {
    if (entry.store_id !== 1 && entry.store?.slug !== "steam" && entry.store?.name?.toLowerCase() !== "steam") continue;
    if (!entry.url || !URL.canParse(entry.url)) continue;
    const url = new URL(entry.url);
    if (!["https:", "http:"].includes(url.protocol) || url.hostname !== "store.steampowered.com") continue;
    const id = Number(url.pathname.match(/^\/app\/(\d+)(?:\/|$)/)?.[1]);
    if (Number.isSafeInteger(id) && id > 0 && id <= 2_147_483_647) ids.add(id);
  }
  return ids;
}

// Both callers request the US store. A zero-dollar promotion is not a
// permanent change of business model. Never derive a low from a discount.
export function steamOffer(appId, data, freeTag = false) {
  if (!Number.isSafeInteger(appId) || appId <= 0 || data?.steam_appid !== appId ||
      data.type !== 'game' || data.release_date?.coming_soon !== false) return null;
  const quote = data.price_overview;
  if (data.is_free === true && !quote) return { priceCurrent: 0, priceCurrency: 'USD', isFree: true };
  if (data.is_free !== false || freeTag || quote?.currency !== 'USD' ||
      !Number.isSafeInteger(quote.final) || !Number.isSafeInteger(quote.initial) ||
      quote.final <= 0 || quote.final > quote.initial || quote.initial > 2147483647) return null;
  return { priceCurrent: quote.final, priceCurrency: 'USD', isFree: false };
}
