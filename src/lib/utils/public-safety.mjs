// Mature age ratings and content warnings are not adult-only classifications.
// Shared by public responses and provider ingestion.
const explicit = /\b(?:nsfw|hentai|porn(?:ography|ographic)?|erotic(?:a)?|adult[ -]?only|adults[ -]?only|explicit sex(?:ual content)?|sex game|sexual simulation)\b/i;
// Steam apps 4234910 and 2060080 are explicitly classified Adult Only. Some
// providers omit content descriptors and provide only the exact title.
const reviewedAdultTitle = /^(?:taboo university(?:\s*[-:]\s*|\s+)book (?:two|2)|fap goddess)$/i;
// Use the PostgreSQL word boundary under the C collation for the sitemap projection.
export const explicitContentPostgresPattern = explicit.source.replaceAll('\\b', '\\y');
export function isPublicContentAllowed({ title = '', name = '', tags = [], genres = [], description = '' }) {
  if ((tags != null && !Array.isArray(tags)) || (genres != null && !Array.isArray(genres))) return false;
  const terms = [...(tags || []), ...(genres || [])].map(value => {
    if (typeof value === 'string') return value;
    return typeof value?.name === 'string' ? value.name : typeof value?.slug === 'string' ? value.slug : '';
  });
  return ![title, name].some(value => typeof value === 'string' && reviewedAdultTitle.test(value.trim()))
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
