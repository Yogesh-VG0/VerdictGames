import { reviewedSpelling } from '../utils/catalogue-spelling.mjs';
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

export function getGameNotices(game: Pick<Game, "slug" | "steamAppId"> & Partial<Pick<Game,"id">>): GameNotice[] {
  const owner = reviewedSpelling({id:game.id,slug:game.slug,steam_app_id:game.steamAppId});
  if (owner) return [{
    id: 'alternate-title',
    title: 'Alternate title',
    body: 'Your saved items and reviews stay here. The main listing has the current rating.',
    ctaHref: '/game/' + owner.target,
    ctaLabel: 'View ' + owner.title,
  }];
  // https://tobyfox.itch.io/deltarune and https://store.steampowered.com/app/1671210/
  if (game.slug === 'deltarune-itch') return [{
    id: 'separate-full-game',
    title: 'This is the free demo',
    body: 'It covers Chapters 1 and 2. The full game is a separate paid release from June 2025. Its Steam reviews and player counts do not apply here.',
    ctaHref: 'https://store.steampowered.com/app/1671210/',
    ctaLabel: 'View the full game on Steam',
  }];
  // https://store.steampowered.com/app/730/CounterStrike_2/
  if (game.slug === 'counter-strike-2' && game.steamAppId === 730) return [{
    id: 'shared-steam-reviews',
    title: 'Steam review history',
    body: 'Steam app 730 includes reviews for both versions. Reviews before September 27, 2023 refer to Counter-Strike: Global Offensive.',
    ctaHref: '/game/counter-strike-global-offensive',
    ctaLabel: 'View the legacy game',
  }];

  // https://blog.playstation.com/archive/2016/05/23/survival-adventure-7-days-to-die-hits-ps4-on-1st-july
  if (game.slug === '7-days-to-die' && game.steamAppId === 251570) return [{
    id: 'console-editions',
    title: 'Console editions and ratings',
    body: 'Telltale published the original console edition in 2016. The PS5 and Xbox Series editions followed in 2024. IGDB reports a combined critic rating without a platform breakdown. It measures critic reviews separately from player feedback.',
  }];

  if (game.steamAppId === LEGACY_CSGO_APP_ID || game.slug === "counter-strike-global-offensive") {
    return [
      {
        id: "legacy-csgo",
        title: "Legacy Counter-Strike listing",
        body: "This page preserves the Counter-Strike: Global Offensive catalogue entry. Its historical scoring count may overlap with Counter-Strike 2. Steam app 730 now reports Counter-Strike 2 activity.",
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
