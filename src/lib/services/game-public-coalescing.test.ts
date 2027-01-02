import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { GET as editorial } from "@/app/api/games/[slug]/editorial/route";
import { GET as requirements } from "@/app/api/games/[slug]/system-requirements/route";

afterEach(()=>vi.unstubAllEnvs());
const state = vi.hoisted(() => ({
  editorial: vi.fn(),
  steam: vi.fn(), read: vi.fn(),
}));
vi.mock("@/lib/supabase/public", () => ({
  getPublicSupabase: () => ({
    from: () => ({
      select: () => {
        const query = { eq: () => query, order: () => query, abortSignal: state.editorial };
        return query;
      },
    }),
  }),
}));
vi.mock("@/lib/external/steam", () => ({
  getSteamAppDetails: state.steam,
  extractSystemRequirements: () => ({ minimum: "fixture" }),
}));
vi.mock("@/lib/services/public-steam-game", () => ({
  loadPublicSteamGame: async () => ({ id: "test", steam_app_id: 27, title: "Fixture" }),
}));

vi.mock("@/lib/supabase/server",()=>({
  getServerSupabase:()=>({from:()=>({select:()=>({eq:()=>({abortSignal:()=>({maybeSingle:state.read})})})})})
}));
const request = new NextRequest("https://fixture.invalid/game/public");
const params = { params: Promise.resolve({ slug: "public" }) };

it("shares concurrent published editorial reads and retries after a shared failure", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    state.editorial.mockResolvedValueOnce({ error: new Error("fixture database failure") })
      .mockResolvedValueOnce({ data: [{ title: "Published" }] });
    const failed = await Promise.all([editorial(request, params), editorial(request, params)]);
    expect(failed.map(response => response.status)).toEqual([503, 503]);
    expect(state.editorial).toHaveBeenCalledTimes(1);
    const retry = await editorial(request, params);
    expect(await retry.json()).toMatchObject({ success: true, data: { reviews: [{ title: "Published" }] } });
    expect(state.editorial).toHaveBeenCalledTimes(2);
  } finally { log.mockRestore(); }
});

it("shares concurrent Steam system requirements work by verified Steam app ID", async () => {
  vi.stubEnv('VERDICT_SAVED_STEAM_PANELS','1');
  state.read.mockResolvedValue({data:{payload:{id:"test",app:27,slug:"public",version:1,source:"steam",at:Date.now(),
    fields:{requirements:{pc:{minimum:"fixture"}},news:[],achievements:{total:0,achievements:[]}}}}});
  const both = await Promise.all([requirements(request, params), requirements(request, params)]);
  expect(both.map(response => response.status)).toEqual([200, 200]);
  expect(state.read).toHaveBeenCalledTimes(1);
  expect(state.steam).not.toHaveBeenCalled();
  for(const response of both) expect(await response.json()).toMatchObject({data:{steamAppId:27,requirements:{pc:{minimum:"fixture"}}}});
});

it('preserves coalesced requirements when saved Steam panels are disabled',async()=>{
  vi.stubEnv('VERDICT_SAVED_STEAM_PANELS','0');
  state.read.mockClear();
  state.steam.mockResolvedValue({steam_appid:27});
  const both=await Promise.all([requirements(request,params),requirements(request,params)]);
  expect(state.read).not.toHaveBeenCalled();
  expect(state.steam).toHaveBeenCalledExactlyOnceWith(27,true);
  for(const response of both)expect(await response.json()).toMatchObject({data:{requirements:{minimum:'fixture'}}});
});
