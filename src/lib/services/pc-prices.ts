import { getCheapSharkDeals, getCheapSharkGame, cheapSharkDealUrl, getStoreName } from '@/lib/external/cheapshark';

const titleKey = (s: string) => s.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const cents = (s: unknown) => typeof s === 'string' && /^\d{1,6}\.\d{2}$/.test(s) ? Number(s.replace('.', '')) : null;

// User-requested US prices only. A zero-dollar offer does not classify the game.
export async function readPCPrices(title: string, app: number, releaseDate?: string | null) {
  const key = titleKey(title);
  // This app was previously attached to a demo. Do not rediscover its
  // quarantined third-party price history by title or Steam ID.
  if (app === 1671210) return null;
  if (!key || !Number.isSafeInteger(app) || app <= 0) return null;
  const sameGame = (g: { steamAppID: string | null; title: string }) =>
    g?.steamAppID === String(app) && typeof g.title === 'string' && titleKey(g.title) === key;
  const matches = await getCheapSharkDeals({ steamAppId: app, sortBy: 'Price', pageSize: 20 });
  if (!Array.isArray(matches)) return null;
  const ids = new Set(matches.filter(sameGame).map(d => d.gameID));
  const [id] = ids;
  if (ids.size !== 1 || !/^[1-9]\d{0,10}$/.test(id)) return null;
  const info = await getCheapSharkGame(id);
  if (!info || !sameGame(info.info) || !Array.isArray(info.deals)) return null;
  const offers = info.deals.flatMap(row => {
    const amount = cents(row?.price);
    const retail = cents(row?.retailPrice);
    if (amount === null || !/^[1-9]\d{0,4}$/.test(row.storeID) ||
        typeof row.dealID !== 'string' || !/^[a-zA-Z0-9%+=/_-]{1,512}$/.test(row.dealID)) return [];
    try {
      return [{ amount, store: getStoreName(row.storeID), price: '$' + row.price,
        retailPrice: retail !== null && retail > amount ? '$' + row.retailPrice : null,
        savings: retail !== null && retail > amount ? Math.round(100 * (retail - amount) / retail) + '%' : null,
        dealUrl: cheapSharkDealUrl(row.dealID) }];
    } catch { return []; }
  }).sort((a,b) => a.amount - b.amount);
  if (!offers.length) return null;
  const low = cents(info.cheapestPriceEver?.price);
  const observed = info.cheapestPriceEver?.date;
  const released = releaseDate && /^\d{4}-\d{2}-\d{2}$/.test(releaseDate)
    ? Date.parse(releaseDate + 'T00:00:00Z') : NaN;
  const valid = Number.isFinite(released) && new Date(released).toISOString().slice(0, 10) === releaseDate &&
    observed * 1000 >= released && low !== null && low <= offers[0].amount && Number.isSafeInteger(observed) &&
    observed > 0 && observed <= Date.now() / 1000;
  return {
    priceCurrent: offers[0].amount, priceCurrency: 'USD', priceLowest: valid ? low : null,
    lowestDay: valid ? new Date(observed * 1000).toISOString().slice(0, 10) : null,
    offer: offers[0], deals: offers.filter(o => o.retailPrice).slice(0,10),
  };
}
