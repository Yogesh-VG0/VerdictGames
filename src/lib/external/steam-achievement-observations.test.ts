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
