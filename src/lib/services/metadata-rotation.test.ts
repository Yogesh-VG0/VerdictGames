import { expect, it } from "vitest";
import { compareMetadata, interleaveRotation } from "../../../scripts/lib/metadata-rotation.mjs";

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

const tagged = { ...game, release_status:null, tags:["Early Access"] };
const early = { ...full, date:Date.parse(game.release_date)/1000, status:{name:"Early Access"} };
const ongoing = { ...source, game_status:{status:"Early Access"}, release_dates:[early] };

it("repairs confirmed Early Access without replacing history with a future port", () => {
  const later = {...full,date:Date.parse("2027-03-01")/1000};
  const result = compareMetadata(tagged,{...ongoing,release_dates:[later,early]},now);
  expect(result.patch).toEqual({release_status:"early_access"});
  expect(compareMetadata(game,{...ongoing,release_dates:[later,early]},now).outcome).toBe("current");
  expect(compareMetadata(tagged,source,now).patch).toEqual({release_status:"released",release_date:"2026-11-12"});
});

it.each([{game_status:null},{game_status:{status:"Not Early Access"}},{platforms:[null]},
  {release_dates:[early,full]},{release_dates:[{...early,date:early.date-86400}]}])(
  "leaves contradictory or malformed lifecycle evidence unresolved %o", override => {
    expect(compareMetadata(tagged,{...ongoing,...override},now).outcome).toBe("review");
  });

it("restores historical hardware without inferring modern ports or overwriting existing platforms", () => {
  const evidence = {...ongoing, platforms:[{name:"Nintendo 64"},{name:"PlayStation 2"},{name:"Nintendo 64"},{name:"Unknown"}]};
  expect(compareMetadata({...game,platforms:[]},evidence,now).patch).toEqual({platforms:["Nintendo 64","PlayStation 2"]});
  expect(compareMetadata(game,evidence,now).patch).toBeUndefined();
});

it("requires two independent owner claims and the matching IGDB Steam URL on a shared IGDB id", () => {
  const contested = {...game,shared:true,cross_claim:true};
  const linked = {...source,websites:[{url:"https://store.steampowered.com/app/27/"}]};
  expect(compareMetadata(contested,linked,now).patch).toEqual({release_status:"released",release_date:"2026-11-12"});
  expect(compareMetadata(contested,source,now).outcome).toBe("review");
  expect(compareMetadata({...contested,cross_claim:false},linked,now).outcome).toBe("review");
  expect(compareMetadata({...contested,steam_app_id:30},linked,now).outcome).toBe("review");
});

it("fills an absent playable day without recording a graduation or accepting an estimate", () => {
  expect(compareMetadata({...tagged,release_date:null},ongoing,now).patch)
    .toEqual({release_date:"2024-04-20",release_status:"early_access"});
  expect(compareMetadata({...game,release_date:null},ongoing,now).patch).toEqual({release_date:"2024-04-20"});
  const estimate = {...early,date_format:{format:"YYYY"}};
  expect(compareMetadata({...tagged,release_date:null},{...ongoing,release_dates:[estimate]},now).patch)
    .toEqual({release_status:"early_access"});
});

it("shares even the first permitted fetch with the oldest games and keeps every admitted row once", () => {
  // PostgreSQL row_number() can arrive as text.
  const pending = Array.from({length:8},(_,i)=>({outcome:"pending",backlog_n:String(i+1)}));
  const urgent = Array.from({length:120},(_,i)=>({urgent:true,n:String(i+1)}));
  const gaps = Array.from({length:64},(_,i)=>({incomplete:true,gap_n:String(i+1)}));
  const oldest = Array.from({length:308},(_,i)=>({id:i}));
  const input = [...pending,...urgent,...gaps,...oldest];
  const result = interleaveRotation(input);
  expect(result.slice(0,100)).toEqual([...pending,...urgent.slice(0,24),...gaps.slice(0,13),...oldest.slice(0,55)]);
  expect(result).toHaveLength(500);
  expect(new Set(result)).toEqual(new Set(input));
  expect(result.filter((row: object) => "id" in row)).toEqual(oldest);
  expect(interleaveRotation(urgent)).toEqual(urgent);
  expect(interleaveRotation([])).toEqual([]);
  expect(interleaveRotation([...gaps,...oldest.slice(0,4)])).toHaveLength(68);
});
