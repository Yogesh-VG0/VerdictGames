import { afterEach, expect, it, vi } from 'vitest';
import { readPCPrices } from './pc-prices';
import { reviewedGameMetadata } from '../utils/reviewed-game-metadata.mjs';

vi.mock('@/lib/utils/providerUsage', () => ({ recordProviderUsage: vi.fn() }));
afterEach(() => vi.unstubAllGlobals());

const game = { title: 'Hades', steamAppID: '1145360', gameID: '196149' };
const offer = { storeID:'1', price:'24.99', retailPrice:'24.99', dealID:'abc%2Bdef%3D' };
const info = { info:game, deals:[offer], cheapestPriceEver:{ price:'6.24', date:1758129350 } };
function stub(rows: unknown, detail: unknown = info) {
  const send = vi.fn().mockResolvedValueOnce(Response.json(rows)).mockResolvedValueOnce(Response.json(detail));
  vi.stubGlobal('fetch', send);
  return send;
}
const read = () => readPCPrices('Hades',1145360,'2020-09-17');

it('binds the price, redirect and observed USD low to the same Steam edition', async () => {
  const send = stub([game]);
  expect(await read()).toMatchObject({ priceCurrent:2499, priceLowest:624, priceCurrency:'USD',
    offer:{dealUrl:'https://www.cheapshark.com/redirect?dealID=abc%2Bdef%3D'}, deals:[] });
  expect(send.mock.calls[1][0]).toBe('https://www.cheapshark.com/api/1.0/games?id=196149');
});

it('rejects ambiguous, mismatched and malformed price evidence', async () => {
  for (const rows of [[], [{...game,title:'Hades II'}], [{...game,steamAppID:'22'}], [game,{...game,gameID:'2'}]]) {
    const send = stub(rows);
    expect(await read()).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
  }
  for (const detail of [{...info,info:{...game,title:'Hades Deluxe'}}, {...info,info:{...game,steamAppID:'22'}},
    {...info,deals:[{...offer,price:'12.2usd'}]}, {...info,deals:[{...offer,dealID:'%'}]}]) {
    stub([game],detail);
    expect(await read()).toBeNull();
  }
});

it('never derives a historical low or permanent entitlement from a promotion', async () => {
  stub([game], {...info,deals:[{...offer,price:'0.00'}]});
  const result = await read();
  expect(result).toMatchObject({ priceCurrent:0, priceLowest:null, lowestDay:null });
  expect(result).not.toHaveProperty('isFree');
});

it('stops on throttling without a title fallback', async () => {
  const send = vi.fn().mockResolvedValue(new Response('',{status:429}));
  vi.stubGlobal('fetch',send);
  await expect(read()).rejects.toThrow('unavailable');
  expect(send).toHaveBeenCalledTimes(1);
});

it('withholds unsupported free claims only for reviewed identities', () => {
  const row = {id:'ff757ca3-a853-4e9a-8056-5e8ea96cc21f',slug:'breach',steam_app_id:421650,monetization:'Free',is_free:false};
  expect(reviewedGameMetadata(row).monetization).toBe('Unknown');
  for (const delta of [{is_free:true},{slug:'another'},{steam_app_id:1},{id:'another'}])
    expect(reviewedGameMetadata({...row,...delta}).monetization).toBeUndefined();
});

it('suppresses lows before release or without a valid day, without discarding the current quote', async () => {
  for (const release of ['2025-09-19', '2025-02-29', '2025', null]) {
    stub([game]);
    expect(await readPCPrices('Hades', 1145360, release)).toMatchObject({
      priceCurrent: 2499, priceLowest: null, lowestDay: null,
    });
  }
});

it('does not look up a mixed edition via a newly assigned Steam binding', async () => {
  const send = stub([game]);
  expect(await readPCPrices('DELTARUNE', 1671210, '2025-06-04')).toBeNull();
  expect(send).not.toHaveBeenCalled();
});
