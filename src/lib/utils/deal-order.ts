import type { GXDeal } from '@/lib/types';

export type DealsSortMode = 'discount' | 'price-low' | 'price-high' | 'name';

export function hasComparablePrice(deal: GXDeal): deal is GXDeal & { price: number; currency: string } {
  return !deal.isPromotion && typeof deal.price === 'number' && Number.isFinite(deal.price) && deal.price >= 0 &&
    typeof deal.currency === 'string' && /^[A-Z]{3}$/.test(deal.currency);
}

export function offerDiscount(deal: GXDeal): number {
  if (!hasComparablePrice(deal) || !deal.originalPrice || deal.originalPrice <= deal.price) return 0;
  return Math.round(100 * (deal.originalPrice - deal.price) / deal.originalPrice);
}

export function orderDeals(deals: GXDeal[], sort: DealsSortMode): GXDeal[] {
  if (sort === 'name') return deals.toSorted((left, right) => left.title.localeCompare(right.title));
  if (sort === 'discount') return deals.toSorted((left, right) => offerDiscount(right) - offerDiscount(left));
  const direction = sort === 'price-low' ? 1 : -1;
  return deals.toSorted((left, right) => {
    if (!hasComparablePrice(left)) return hasComparablePrice(right) ? 1 : 0;
    if (!hasComparablePrice(right)) return -1;
    return left.currency.localeCompare(right.currency) || direction * (left.price - right.price);
  });
}
