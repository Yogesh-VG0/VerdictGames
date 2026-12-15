import { expect, it } from "vitest";
import { compareMetadata } from "../../../scripts/lib/metadata-rotation.mjs";

const now = new Date("2026-11-14T00:00:00Z");
const game = { igdb_id: 415, title: "Island", release_date: "2024-04-20", release_status: "early_access",
  developer: "Local", platforms: ["PC"], genres: ["RPG"], steam_app_id: 27 };
const full = { date: Date.parse("2026-11-12") / 1000, date_format: { format: "YYYYMMDD" }, status: { name: "Full Release" } };
const source = { id: 415, game_type: 0, name: "Island", slug: "island", updated_at: full.date,
  game_status: { status: "Released" }, release_dates: [full] };

it("requires exact full launch evidence and preserves a known release", () => {
  expect(compareMetadata(game,source,now).patch).toEqual({release_date:"2026-11-12",release_status:"released"});
  expect(compareMetadata(game,{...source, release_dates:[]},now).outcome).toBe("review");
  expect(compareMetadata({...game,release_status:"released"},source,now).patch).toBeUndefined();
});

it.each([{id:17},{name:"Island Deluxe"},{game_type:1},{updated_at:full.date+900000},
  {websites:[{url:"https://store.steampowered.com/app/77/"}]}])("quarantines inconsistent evidence %o", override => {
  expect(compareMetadata(game,{...source,...override},now).outcome).toBe("review");
});

it("does not advance manual choices or accept an older provider revision", () => {
  expect(compareMetadata({...game,is_featured_manual:true},source,now).outcome).toBe("review");
  expect(compareMetadata({...game,provider_updated_at:now},source,now).outcome).toBe("review");
});
