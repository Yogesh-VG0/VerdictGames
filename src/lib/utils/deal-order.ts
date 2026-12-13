import type { GXDeal } from '@/lib/types';

export type DealsSortMode = 'feed' | 'discount' | 'price-low' | 'price-high' | 'name';

export function hasComparablePrice(deal: GXDeal): deal is GXDeal & { price: number; currency: string } {
  return !deal.isPromotion && typeof deal.price === 'number' && Number.isFinite(deal.price) && deal.price >= 0 &&
    typeof deal.currency === 'string' && /^[A-Z]{3}$/.test(deal.currency);
}

export function offerDiscount(deal: GXDeal): number {
  const advertised = deal.advertisedDiscount;
  if (!deal.isPromotion && deal.dealType === 'percentage' && deal.buyUrl && deal.price == null &&
    deal.originalPrice == null && typeof advertised === 'number' && Number.isInteger(advertised) &&
    advertised > 0 && advertised < 100) return advertised;
  if (!hasComparablePrice(deal) || !deal.originalPrice || deal.originalPrice <= deal.price) return 0;
  return Math.round(100 * (deal.originalPrice - deal.price) / deal.originalPrice);
}

export function dealSortOptions(deals: GXDeal[]) {
  const options: { value: DealsSortMode; label: string }[] = [];
  if (deals.some(deal => offerDiscount(deal) > 0)) options.push({value:'discount', label:deals.some(deal => deal.advertisedDiscount) ? 'Biggest listed discount' : 'Biggest discount'});
  options.push({value:'feed', label:'Store listings'});
  if (deals.some(hasComparablePrice)) {
    options.push({value:'price-low', label:'Lowest price by currency'}, {value:'price-high', label:'Highest price by currency'});
  }
  options.push({value:'name', label:'Name A–Z'});
  return options;
}

export function orderDeals(deals: GXDeal[], sort: DealsSortMode): GXDeal[] {
  if (sort === 'feed') return [...deals];
  if (sort === 'name') return deals.toSorted((left, right) => left.title.localeCompare(right.title));
  if (sort === 'discount') return deals.toSorted((left, right) => offerDiscount(right) - offerDiscount(left));
  const direction = sort === 'price-low' ? 1 : -1;
  return deals.toSorted((left, right) => {
    if (!hasComparablePrice(left)) return hasComparablePrice(right) ? 1 : 0;
    if (!hasComparablePrice(right)) return -1;
    return left.currency.localeCompare(right.currency) || direction * (left.price - right.price);
  });
}
