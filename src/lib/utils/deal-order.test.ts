import {expect, it} from 'vitest';
import type {GXDeal} from '../types';
import {dealSortOptions, orderDeals} from './deal-order';

const listing = {title:'B',price:null,currency:null} as GXDeal;
const paid = {...listing,title:'A',price:10,currency:'USD'};
const discount = {...paid,originalPrice:20};
const options = (deal:GXDeal) => dealSortOptions([deal]).map(option => option.value);

it('publishes only sorts supported by the current listings', () => {
  expect(options(listing)).toEqual(['feed','name']);
  expect(options({...discount,isPromotion:true})).toEqual(['feed','name']);
  expect(options(paid)).toEqual(['feed','price-low','price-high','name']);
  expect(options(discount)).toContain('discount');
  expect(orderDeals([listing,paid], 'name')).toEqual([paid,listing]);
  expect(orderDeals([listing,paid], 'feed')).toEqual([listing,paid]);
});
