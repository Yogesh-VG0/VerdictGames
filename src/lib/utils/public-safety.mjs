// Mature age ratings and content warnings are not adult-only classifications.
// Shared by public responses and provider ingestion.
const explicit = /\b(?:nsfw|hentai|porn(?:ography|ographic)?|erotic(?:a)?|adult[ -]?only|adults[ -]?only|explicit sex(?:ual content)?|sex game|sexual simulation)\b/i;
// Exact titles with reviewed adult-only evidence. Some catalogue projections
// and providers omit the content classification.
const reviewedAdultTitles = new Set([
  'fap goddess',          // Steam app 2060080
  'freshwomen - season 1', // Steam app 1350650
  'sex with the devil',    // Steam app 1202690
  "cat's kiss",           // Steam app 1409770
  'star channel 34',      // Author's itch.io release
  'honey select 2- libido', // Illusion base release
]);
const reviewedTabooTitle = /^taboo university(?:\s*[-:]\s*|\s+)book (?:two|2)$/i; // Steam app 4234910

// Steamworks EUGCContentDescriptorID 3 is Adult Only Sexual Content.
// Use it only when the returned record confirms the requested app identity.
export function hasSteamAdultOnlyDescriptor(app, appId) {
  return Number.isSafeInteger(appId) && appId > 0 && app?.steam_appid === appId
    && Array.isArray(app.content_descriptors?.ids) && app.content_descriptors.ids.includes(3);
}
// Use the PostgreSQL word boundary under the C collation for the sitemap projection.
export const explicitContentPostgresPattern = explicit.source.replaceAll('\\b', '\\y');
// Steam lists this product as desktop customization software. This eligibility
// check is independent of age ratings and never changes an adult flag.
// https://store.steampowered.com/app/431960/Wallpaper_Engine/
export function isReviewedSoftware(row) {
  const title = row.title ?? row.name;
  return typeof title === 'string' && /^wallpaper engine$/i.test(title.trim()) &&
    (row.steam_app_id === 431960 || row.rawg_id === 817974 || row.id === 817974 || row.slug === 'wallpaper-engine');
}

export function isPublicContentAllowed(row) {
  if (isReviewedSoftware(row)) return false;
  const { title = '', name = '', tags = [], genres = [], description = '', is_adult = false } = row;
  if (is_adult === true || (tags != null && !Array.isArray(tags)) || (genres != null && !Array.isArray(genres))) return false;
  const terms = [...(tags || []), ...(genres || [])].map(value => {
    if (typeof value === 'string') return value;
    return typeof value?.name === 'string' ? value.name : typeof value?.slug === 'string' ? value.slug : '';
  });
  return ![title, name].some(value => typeof value === 'string' &&
    (reviewedAdultTitles.has(value.trim().toLowerCase()) || reviewedTabooTitle.test(value.trim())))
    && !explicit.test(`${title}\n${name}\n${description || ''}`)
    && !terms.some(value => explicit.test(value) || /^(?:adult|adult content)$/i.test(value.trim()));
}
export function isPublicRawgContentAllowed(item) {
  // RAWG mislabels this exact identity Adults Only. Authoritative ESRB: Mature
  // 17+, https://www.esrb.org/ratings/40077/kingdom-come-deliverance-ii/
  // Correct the rating only; explicit-content checks still apply.
  const verifiedMature=item.id===980502 && item.name==='Kingdom Come: Deliverance II';
  const ageRating=verifiedMature?'mature':item.esrb_rating?.slug || item.esrb_rating?.name || '';
  return !/adults[ -]?only/i.test(ageRating) && isPublicContentAllowed(item);
}
