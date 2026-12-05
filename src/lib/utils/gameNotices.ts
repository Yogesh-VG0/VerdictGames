import type { Game } from "@/lib/types";

export interface GameNotice {
  id: string;
  title: string;
  body: string;
  ctaHref?: string;
  ctaLabel?: string;
}

const COUNTER_STRIKE_2_SLUG = "/game/counter-strike-2";
const LEGACY_CSGO_APP_ID = 4465480;

export function getGameNotices(game: Pick<Game, "slug" | "steamAppId">): GameNotice[] {
  if (game.steamAppId === LEGACY_CSGO_APP_ID || game.slug === "counter-strike-global-offensive") {
    return [
      {
        id: "legacy-csgo",
        title: "Legacy Counter-Strike listing",
        body: "This page preserves the Counter-Strike: Global Offensive catalogue entry. Steam app 730 now reports Counter-Strike 2 activity.",
        ctaHref: COUNTER_STRIKE_2_SLUG,
        ctaLabel: "View Counter-Strike 2",
      },
    ];
  }

  if (game.slug === "muse" && game.steamAppId === 2416450) return [{
    id: "mouse-original-listing",
    title: "Original MOUSE listing",
    body: "This catalogue entry uses the game’s earlier title. The current release listing is MOUSE: P.I. For Hire.",
    ctaHref: "/game/mouse-pi-for-hire",
    ctaLabel: "View MOUSE: P.I. For Hire",
  }];

  return [];
}
