import { isProviderHeroArtwork, isSteamPortraitArtwork, needsProviderPortrait, selectLandscapeArtwork } from "./artwork-policy.mjs";
import cataloguePosters from './catalogue-posters.json';
import { reviewedUpcomingArtwork } from './reviewed-upcoming-artwork';
import { matchReviewedNintendoPreview } from './reviewed-nintendo-release.mjs';

export function artworkTitleKey(title: string): string {
  return title.toLowerCase().replace(/\s+\(archetype entertainment\)$/i, '').normalize('NFKD').replace(/[^a-z0-9]/g, '');
}

// GX uses opaque filenames for both orientations. Only the vertical field
// receives this fragment, which browsers never send to the image server.
export function gxAsset(value?: string | null, vertical=false): string | null {
  if (!value) return null;
  try {
    const u = new URL(value);
    if (u.origin !== 'https://proxy.gxcorner.games' || u.username || u.password) return null;
    // Subscription entries can wrap the IGDB cover key instead of an asset URL.
    const key = vertical && /^\/resizer\/igdb\/cover_big_2x%2F(co[a-z0-9]+)$/.exec(u.pathname);
    if (key) return 'https://images.igdb.com/igdb/image/upload/t_cover_big_2x/' + key[1] + '.webp';
    if (!u.pathname.startsWith('/resizer/assets/')) return null;
    u.hash = vertical ? 'gx-vertical' : '';
    return u.href;
  } catch { return null; }
}

/** URL shape is evidence of asset type, never proof of rights or pixel quality. */
export function isPortraitArtwork(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return !parsed.username && !parsed.password && !parsed.port && parsed.protocol === 'https:' && (
      parsed.hostname === 'images.igdb.com' && /^\/igdb\/image\/upload\/t_cover_(?:big|small)(?:_2x)?\/[a-z0-9]+\.(?:jpg|png|webp)$/i.test(parsed.pathname)
      || isSteamPortraitArtwork(url) || (parsed.hash === '#gx-vertical' && gxAsset(url,true) === url)
    );
  } catch { return false; }
}

export function artworkKind(url?: string | null): 'cover' | 'artwork' | undefined {
  if (isPortraitArtwork(url)) return 'cover';
  const steamLandscape = /^https:\/\/(?:[^/]+\.)?(?:steamstatic\.com|akamaihd\.net)\/(?:store_item_assets\/)?steam\/apps\/\d+\/(?:[^/]+\/)?(?:header|library_hero(?:_2x)?|ss_[a-z0-9]+)\./i;
  return url && (isProviderHeroArtwork(url) || steamLandscape.test(url)) ? 'artwork' : undefined;
}

// Each candidate comes from the same record. Never promote a landscape
// fallback, an unrecognised host, or an inferred Steam URL to a poster.
export function cardBackdrop(...sources: (string | null | undefined)[]) {
  for (const src of sources) {
    if (!src || isPortraitArtwork(src)) continue;
    try {
      const url = new URL(src);
      if (url.protocol !== 'https:' || url.username || url.password || url.port) continue;
      const { hostname, pathname } = url;
      if ((hostname === 'media.rawg.io' && /^\/media\/(games|screenshots)\//.test(pathname)) ||
          (hostname === 'images.igdb.com' && pathname.startsWith('/igdb/image/upload/') && (!pathname.includes('/t_screenshot') || /\/t_screenshot_[a-z0-9_]+\/(?:sc[a-z0-9]{4,}|[a-z0-9]{16,})\.(?:jpg|webp|png)$/i.test(pathname))) ||
          (hostname === 'images.ctfassets.net' && pathname.startsWith('/er9ta1axz3q5/')) ||
          (hostname === 'is1-ssl.mzstatic.com' && pathname.startsWith('/image/thumb/')) ||
          hostname === 'play-lh.googleusercontent.com' ||
          (hostname === 'res.cloudinary.com' && pathname.includes('/image/upload/')) ||
          (hostname === 'cms-assets.xboxservices.com' && pathname.startsWith('/assets/')) ||
          gxAsset(src) ||
          (['cdn.akamai.steamstatic.com', 'shared.akamai.steamstatic.com', 'shared.fastly.steamstatic.com',
            'cdn.cloudflare.steamstatic.com', 'steamcdn-a.akamaihd.net'].includes(hostname)
            && /^\/(?:store_item_assets\/)?steam\/apps\/\d+\//.test(pathname))) return src;
    } catch { continue; }
  }
  return null;
}

export function cardPortraits(...candidates: (string | null | undefined)[]) {
  const covers = [...new Set(candidates)].filter((url): url is string => !!url && isPortraitArtwork(url));
  const image = covers.find(url => url.startsWith('https://images.igdb.com/')) ?? covers.find(url => isSteamPortraitArtwork(url)) ?? covers[0] ?? null;
  return { image, alternate: covers.find(url => url !== image) };
}

type CardArtwork = {
  image: string | null;
  imageKind?: 'cover' | 'artwork';
  landscapeImage?: string | null;
  landscapeImageKind?: 'cover' | 'artwork';
};

/** Both assets belong to the same catalogue/preview record. Never borrow
 * a similarly named game's cover, including when retrying a failed download. */
export function selectCardArtwork(game: CardArtwork, wide: boolean) {
  const primary = { image: game.image, imageKind: artworkKind(game.image) ?? game.imageKind };
  const secondary = { image: game.landscapeImage, imageKind: artworkKind(game.landscapeImage) ?? game.landscapeImageKind };
  const requested = wide ? 'artwork' : 'cover';
  const useSecondary = secondary.image && (!primary.image ||
    (secondary.imageKind === requested && (wide || primary.imageKind !== requested)));
  const active = useSecondary ? secondary : primary;
  const other = useSecondary ? primary : secondary;
  return { image: active.image || null, imageKind: active.imageKind,
    alternate: other.image && active.image !== other.image ? other.image : undefined };
}

export interface PortraitCandidate { name: string; slug?: string; aliases: string[]; year?: number | null; companies?: string[]; image: string }
export function matchPortrait(game: { name: string; slug: string; released: string | null }, candidates: PortraitCandidate[]): string | null {
  const key = artworkTitleKey(game.name);
  const year = game.released ? Number(game.released.slice(0, 4)) : null;
  const matches = candidates.filter(candidate => [candidate.name, ...candidate.aliases].some(name => artworkTitleKey(name) === key)
    && (!year || !candidate.year || Math.abs(year - candidate.year) <= 1)
    && (!/archetype entertainment/i.test(game.name) || candidate.companies?.some(name => /archetype/i.test(name))));
  const bySlug = matches.filter(candidate => candidate.slug === game.slug);
  // Same-name releases and editions are ambiguous without a provider identity.
  return bySlug.length === 1 ? bySlug[0].image : matches.length === 1 ? matches[0].image : null;
}


type ArtworkFields = {
  id?: string;
  slug?: string;
  cover_image?: string | null;
  header_image?: string | null;
  steam_app_id?: number | null;
  igdb_id?: number | null;
  is_featured_manual?: boolean | null;
};

// The signed Rayman cover is also projected on incumbent catalogue cards
// while they hydrate from the older source. Keep any verified source cover
// or editorial override when it arrives.
const acceptedPortraits = new Map([
  ['009d6bbd-314b-8be3-8ae4-cbe7dff68cf8', { slug: 'rayman-legends-retold', appId: 4084710,
    url: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/4084710/442a7a88ce56547b328c32a66b24f511f166f01e/library_capsule_2x.jpg?t=1796401127' }],
]);

// IGDB co5yqz is the Digital Deluxe Edition. Correct only this exact
// base-game record until the stored asset changes. Never replace manual art.
function correctedEditionCover(row?: ArtworkFields) {
  if (row?.id === 'cc5b9d9a-ff11-463c-ae1b-91ec62df3b60' && row.slug === 'mount-and-blade-ii-bannerlord'
    && row.steam_app_id === 261550 && !row.is_featured_manual
    && row.cover_image === 'https://images.igdb.com/igdb/image/upload/t_cover_big_2x/co5yqz.jpg') {
    return 'https://cdn.akamai.steamstatic.com/steam/apps/261550/library_600x900_2x.jpg';
  }
}

export function reviewedCataloguePortrait(row: ArtworkFields & { id: string; slug: string }) {
  const correction = correctedEditionCover(row);
  if (correction) return correction;
  // A reviewed projection is valid only while the source and the original art agree.
  const entry = Object.hasOwn(cataloguePosters, row.slug)
    ? cataloguePosters[row.slug as keyof typeof cataloguePosters] : undefined;
  if (entry && !row.is_featured_manual && !isPortraitArtwork(row.cover_image)) {
    const [app, igdb, previous, file] = entry;
    const unchanged = previous
      ? row.cover_image?.startsWith('https://media.rawg.io/') && row.cover_image.endsWith('/' + previous)
      : !row.cover_image;
    if (unchanged && typeof file === 'string') {
      if (file.startsWith('https://images.igdb.com/') && igdb && row.igdb_id === igdb && isPortraitArtwork(file)) return file;
      if (app && app === row.steam_app_id) {
        const url = `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${app}/${file}`;
        if (isSteamPortraitArtwork(url, app)) return url;
      }
    }
  }
  const accepted = acceptedPortraits.get(row.id);
  if (accepted && accepted.slug === row.slug && accepted.appId === row.steam_app_id && !row.is_featured_manual
    && needsProviderPortrait(row.cover_image, accepted.appId)) return accepted.url;
}

function matchesStoredSteamApp(value: string | null | undefined, appId: number | null | undefined) {
  if (!value) return false;
  const match = /^https:\/\/[^/]*(?:steamstatic\.com|akamaihd\.net)\/(?:store_item_assets\/)?steam\/apps\/(\d+)\//i.exec(value);
  return !match || Number(match[1]) === appId;
}

// Exclude another app's Steam asset even if the stored URL looks like a
// valid library cover. Keep other art available to the game detail header.
export function catalogueCardCover(row: ArtworkFields & { id: string; slug: string }) {
  const stored = matchesStoredSteamApp(row.cover_image, row.steam_app_id) ? row.cover_image : null;
  const header = matchesStoredSteamApp(row.header_image, row.steam_app_id) ? row.header_image : null;
  const reviewed = reviewedCataloguePortrait(row);
  return cardPortraits(reviewed ?? stored, header).image ?? reviewed ?? stored ?? '';
}

export function portraitArtwork(row: ArtworkFields | undefined, providerBackground?: string | null) {
  const imageCandidates = [correctedEditionCover(row) ?? row?.cover_image, row?.header_image].filter(value => matchesStoredSteamApp(value, row?.steam_app_id));
  const reviewed = row?.id && row.slug && row.is_featured_manual === false
    ? reviewedCataloguePortrait({ ...row, id: row.id, slug: row.slug }) : undefined;
  const portrait = cardPortraits(...imageCandidates, reviewed).image;
  const image = portrait || imageCandidates[0] || providerBackground || null;
  const imageKind: 'cover' | 'artwork' = portrait || isPortraitArtwork(image) || image === row?.cover_image && !artworkKind(image)
    ? 'cover' : 'artwork';
  return { image, imageKind };
}

export function selectCatalogueArtwork(row: ArtworkFields | undefined, providerBackground?: string | null) {
  const { image, imageKind } = portraitArtwork(row, providerBackground);
  const cover = correctedEditionCover(row) ?? row?.cover_image;
  const header = row?.header_image;
  // The catalogue match and RAWG record are already identity-bound by the caller.
  const landscapeHeader = header && matchesStoredSteamApp(header, row?.steam_app_id)
    && header !== cover && !isPortraitArtwork(header) ? header : null;
  const landscapeBackground = providerBackground && !isPortraitArtwork(providerBackground) ? providerBackground : null;
  const landscapeImage = (row?.is_featured_manual && landscapeHeader) || selectLandscapeArtwork({
    existing: landscapeHeader,
    rawg: { background_image: landscapeBackground },
    steamAppId: row?.steam_app_id,
    cover: isPortraitArtwork(cover) ? cover : undefined,
  }) || landscapeBackground || image;
  const landscapeImageKind: 'cover' | 'artwork' = landscapeImage && (isPortraitArtwork(landscapeImage)
    || landscapeImage === cover && !isProviderHeroArtwork(landscapeImage)) ? 'cover' : 'artwork';
  return { image, imageKind, landscapeImage, landscapeImageKind };
}

export function catalogueGameHref(game: { slug: string; rawgId: number; catalogueId?: string }) {
  return '/game/' + game.slug + (!game.catalogueId && Number.isSafeInteger(game.rawgId) && game.rawgId > 0
    ? '?rawgId=' + game.rawgId : '');
}

export function upcomingGameHref(game: { slug: string; rawgId: number; name: string; catalogueId?: string; released?: string | null }) {
  if (game.catalogueId) return catalogueGameHref(game);
  return matchReviewedNintendoPreview({ id: game.rawgId, slug: game.slug, name: game.name, released: game.released ?? null })?.url
    ?? reviewedUpcomingArtwork(game.rawgId, game.name)?.source;
}
