import { isProviderHeroArtwork, isSteamPortraitArtwork, needsProviderPortrait, selectLandscapeArtwork } from "./artwork-policy.mjs";
import { reviewedUpcomingArtwork } from './reviewed-upcoming-artwork';
import { matchReviewedNintendoPreview } from './reviewed-nintendo-release.mjs';

export function artworkTitleKey(title: string): string {
  return title.toLowerCase().replace(/\s+\(archetype entertainment\)$/i, '').normalize('NFKD').replace(/[^a-z0-9]/g, '');
}

/** URL shape is evidence of asset type, never proof of rights or pixel quality. */
export function isPortraitArtwork(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && (
      parsed.hostname === 'images.igdb.com' && /\/t_cover_[a-z0-9_]+\//.test(parsed.pathname)
      || isSteamPortraitArtwork(url)
    );
  } catch { return false; }
}

export function artworkKind(url?: string | null): 'cover' | 'artwork' | undefined {
  if (isPortraitArtwork(url)) return 'cover';
  const steamLandscape = /^https:\/\/(?:[^/]+\.)?(?:steamstatic\.com|akamaihd\.net)\/(?:store_item_assets\/)?steam\/apps\/\d+\/(?:[^/]+\/)?(?:header|library_hero(?:_2x)?|ss_[a-z0-9]+)\./i;
  return url && (isProviderHeroArtwork(url) || steamLandscape.test(url)) ? 'artwork' : undefined;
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
  is_featured_manual?: boolean | null;
};

// The signed Rayman cover is also projected on incumbent catalogue cards
// while they hydrate from the older source. Keep any verified source cover
// or editorial override when it arrives.
const acceptedPortraits = new Map([
  ['009d6bbd-314b-8be3-8ae4-cbe7dff68cf8', { slug: 'rayman-legends-retold', appId: 4084710,
    url: 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/4084710/442a7a88ce56547b328c32a66b24f511f166f01e/library_capsule_2x.jpg?t=1796401127' }],
]);

// Only replace the exact provider edition mismatch. A later change to
// the source image or a manual selection takes precedence.
const editionMismatches = new Map([
  ['cc5b9d9a-ff11-463c-ae1b-91ec62df3b60',
    { slug:'mount-and-blade-ii-bannerlord', appId:261550, editionCover:'co5yqz' }], // Digital Deluxe
  ['5c0fedb7-5431-4d93-945b-bf5087f7e249',
    { slug:'tom-clancys-rainbow-six-siege', appId:359550, editionCover:'co1s53' }], // Gold
]);

function correctedEditionCover(row?: ArtworkFields) {
  if (!row?.id || row.is_featured_manual) return;
  const match = editionMismatches.get(row.id);
  if (match && row.slug === match.slug && row.steam_app_id === match.appId &&
      row.cover_image === `https://images.igdb.com/igdb/image/upload/t_cover_big_2x/${match.editionCover}.jpg`) {
    return `https://cdn.akamai.steamstatic.com/steam/apps/${match.appId}/library_600x900_2x.jpg`;
  }
}

export function reviewedCataloguePortrait(row: ArtworkFields & { id: string; slug: string }) {
  const correction = correctedEditionCover(row);
  if (correction) return correction;
  const accepted = acceptedPortraits.get(row.id);
  if (accepted && accepted.slug === row.slug && accepted.appId === row.steam_app_id && !row.is_featured_manual
    && needsProviderPortrait(row.cover_image, accepted.appId)) return accepted.url;
}

function matchesStoredSteamApp(value: string | null | undefined, appId: number | null | undefined) {
  if (!value) return false;
  const match = /^https:\/\/[^/]*(?:steamstatic\.com|akamaihd\.net)\/(?:store_item_assets\/)?steam\/apps\/(\d+)\//i.exec(value);
  return !match || Number(match[1]) === appId;
}

export function portraitArtwork(row: ArtworkFields | undefined, providerBackground?: string | null) {
  const imageCandidates = [correctedEditionCover(row) ?? row?.cover_image, row?.header_image].filter(value => matchesStoredSteamApp(value, row?.steam_app_id));
  const reviewed = row?.id && row.slug && row.is_featured_manual === false
    ? reviewedCataloguePortrait({ ...row, id: row.id, slug: row.slug }) : undefined;
  const portrait = imageCandidates.find(isPortraitArtwork) ?? reviewed;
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
