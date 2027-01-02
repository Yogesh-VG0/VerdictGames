import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("keeps genuine zero separate from absent and malformed Steam observations", async () => {
  vi.stubEnv("STEAM_API_KEY", "fixture");
  const achievements = ["missing", "zero", "invalid", "known"].map(name => ({
    name, displayName: name, hidden: 0,
  }));
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (url.includes("/GetSchemaForGame/")) {
      expect(init.redirect).toBe("manual");
      expect(url).not.toContain("fixture");
      expect(new URL(url).searchParams.has("key")).toBe(false);
      expect(new Headers(init.headers).get("x-webapi-key")).toBe("fixture");
      return Response.json({game:{availableGameStats:{achievements}}});
    }
    return Response.json({achievementpercentages:{achievements:[
      {name:"missing",percent:""}, {name:"zero",percent:0}, {name:"invalid",percent:101}, {name:"known",percent:"17.5"},
    ]}});
  }));
  const {getSteamAchievements}=await import("./steam");
  const result=await getSteamAchievements(123);
  expect(result.map(a=>[a.name,a.percent])).toEqual([
    ["known",17.5],["zero",0],["missing",null],["invalid",null],
  ]);
});

it("does not turn a failed schema request into an empty game", async () => {
  vi.stubEnv("STEAM_API_KEY", "fixture");
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null,{status:503})));
  const {getSteamAchievements}=await import("./steam");
  await expect(getSteamAchievements(321)).rejects.toThrow("schema unavailable");
});

it("ranks the complete visible schema before materializing the requested prefix", async () => {
  vi.stubEnv("STEAM_API_KEY", "fixture");
  const image = (app: number) => `https://cdn.cloudflare.steamstatic.com/steamcommunity/public/images/apps/${app}/${"a".repeat(40)}.jpg`;
  const achievements = ["unknown", "hidden", "common", "rare"].map(name => ({
    name, displayName: name, hidden: Number(name === "hidden"), icon: image(123), icongray: image(456),
  }));
  vi.stubGlobal("fetch", vi.fn(async (url: string) => url.includes("/GetSchemaForGame/")
    ? Response.json({game:{availableGameStats:{achievements}}})
    : Response.json({achievementpercentages:{achievements:[
      {name:"hidden",percent:99},{name:"common",percent:77},{name:"rare",percent:11},
    ]}})));
  const {getSteamAchievementPage}=await import("./steam");
  const page=await getSteamAchievementPage(123,1);
  expect(page.total).toBe(3);
  expect(page.achievements).toHaveLength(1);
  expect(page.achievements[0]).toMatchObject({name:"common", percent:77, icongray:""});
  expect(page.achievements[0].icon).toContain("/community_assets/images/apps/123/");
});

it("requires independent listing evidence before reporting no separate achievement data", async () => {
  const { standaloneAchievementNotice } = await import("./steam");
  const store = vi.fn();
  vi.stubGlobal("fetch", store);
  const listing = (data: object) => store.mockResolvedValueOnce(Response.json({
    "321": { success: true, data: { steam_appid: 321, type: "game", ...data } },
  }));
  listing({ categories: [{id: 1, description: "Single-player"}] });
  expect(await standaloneAchievementNotice(321)).toMatch(/does not list/);
  listing({ type: "dlc", fullgame: { appid: "100" } });
  expect(await standaloneAchievementNotice(321)).toMatch(/DLC/);
  for (const data of [{}, {categories: []}, {categories: [{id: 22, description: "Steam Achievements"}]},
    {type: "dlc", fullgame: {appid: "321"}}, {type: "dlc", fullgame: {appid: "100"}, achievements: {total: 12}}]) {
    listing(data);
    expect(await standaloneAchievementNotice(321)).toBeNull();
  }
  listing({steam_appid: 999});
  await expect(standaloneAchievementNotice(321)).rejects.toThrow("invalid app record");
  store.mockResolvedValueOnce(new Response(null, {status: 503}));
  await expect(standaloneAchievementNotice(321)).rejects.toThrow("HTTP 503");
});

it.each([429,500,503])("does not publish an empty achievement observation on HTTP %i",async status=>{
  vi.stubEnv("STEAM_API_KEY","fixture");
  vi.stubGlobal("fetch",vi.fn(async(url:string)=>url.includes("/GetSchemaForGame/")
    ? Response.json({game:{availableGameStats:{achievements:[]}}})
    : new Response(null,{status})));
  const {getSteamAchievementPage}=await import("./steam");
  await expect(getSteamAchievementPage(123,100,true)).rejects.toThrow("observation unavailable");
});
