import { expect, it } from "vitest";
import { steamOffer } from "./steam-listing.mjs";

const quote = { currency: "USD", initial: 2999, final: 1499 };
const game = { steam_appid: 12, type: "game", release_date: { coming_soon: false }, is_free: false, price_overview: quote };

it("uses the exact store amount in cents and distinguishes free games", () => {
  expect(steamOffer(12, game)).toEqual({ priceCurrent: 1499, priceCurrency: "USD", isFree: false });
  expect(steamOffer(12, { ...game, is_free: true, price_overview: undefined })).toEqual({
    priceCurrent: 0, priceCurrency: "USD", isFree: true,
  });
});

it("leaves missing, contradictory and non-comparable quotes unknown", () => {
  for (const data of [null, {}, { ...game, type: "dlc" }, { ...game, steam_appid: 13 },
    { ...game, release_date: { coming_soon: true } }, { ...game, is_free: true },
    ...[undefined, { discount_percent: 50 }, { ...quote, currency: "EUR" }, { ...quote, final: 0 },
      { ...quote, final: 3000 }, { ...quote, final: 1.5 }].map(price_overview => ({ ...game, price_overview }))]) {
    expect(steamOffer(12, data)).toBeNull();
  }
  expect(steamOffer(12, game, true)).toBeNull();
});
