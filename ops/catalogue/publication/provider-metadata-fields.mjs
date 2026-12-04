import { isPublicContentAllowed, isPublicRawgContentAllowed } from '../../../src/lib/utils/public-safety.mjs';
import { selectLandscapeArtwork } from '../../../src/lib/utils/artwork-policy.mjs';

const allowedImages = new Set(['media.rawg.io', 'images.igdb.com']);
const maxScreenshots = 8;

export function providerImage(value) {
  if (typeof value !== 'string' || value.length > 512) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !allowedImages.has(url.hostname) ||
        url.username || url.password || url.port || url.search || url.hash ||
        !/\.(?:jpg|jpeg|png|webp)$/i.test(url.pathname)) return null;
    return url.href;
  } catch {
    return null;
  }
}

function description(value) {
  if (typeof value !== 'string') return null;
  const plain = value.trim();
  return plain.length >= 40 && plain.length <= 8000 && !/[<>]/.test(plain) &&
    !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(plain) && isPublicContentAllowed({ description: plain })
    ? plain : null;
}

export function qualifiedRawgMetadata(item, target, listedScreenshots = []) {
  if (item.id !== target.rawg_id || item.slug !== target.slug || !isPublicRawgContentAllowed(item)) return {};
  const header = providerImage(selectLandscapeArtwork({ rawg: item }));
  const summary = description(item.description_raw);
  const screenshots = [...new Set(listedScreenshots.filter(item => item?.is_deleted !== true)
    .map(item => providerImage(item?.image)).filter(Boolean))].slice(0, maxScreenshots);
  return {
    ...(header && { rawg_header_image: header }),
    ...(summary && { rawg_description: summary }),
    ...(screenshots.length && { rawg_screenshots: screenshots }),
  };
}

/** The archive and live source must agree that the display fields are blank.
 * An explicit incumbent value can be an editorial override. */
export function planMissingProviderMetadata(incumbent, authoritative, fields, providerId, releaseCorrections = false, now = Date.now()) {
  if (!incumbent || !authoritative || incumbent.id !== authoritative.id || incumbent.slug !== authoritative.slug ||
      incumbent.rawg_id !== providerId || authoritative.rawg_id !== providerId ||
      incumbent.is_adult || authoritative.is_adult ||
      !isPublicContentAllowed(authoritative)) return {};
  const result = {};
  const header = providerImage(fields.rawg_header_image);
  const summary = description(fields.rawg_description);
  const images = fields.rawg_screenshots;
  if (header && !incumbent.header_image && !authoritative.header_image) result.header_image = header;
  const hasOverview = row => [row.description, row.igdb_summary, row.wikipedia_excerpt].some(text => text?.trim());
  if (summary && !hasOverview(incumbent) && !hasOverview(authoritative)) result.description = summary;
  if (Array.isArray(images) && images.length > 0 && images.length <= maxScreenshots &&
      new Set(images).size === images.length && images.every(image => providerImage(image) === image) &&
      !incumbent.screenshots?.length && !authoritative.screenshots?.length) result.screenshots = images;
  const date = fields.rawg_release_date;
  const timestamp = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(date) : NaN;
  const exactDate = Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === date &&
    fields.rawg_tba !== true && date === authoritative.release_date;
  const oldStatus = String(incumbent.release_status ?? '').replace(/[ _-]+/g, ' ').toLowerCase();
  const newStatus = String(authoritative.release_status ?? '').replace(/[ _-]+/g, ' ').toLowerCase();
  if (exactDate && typeof incumbent.release_date === 'string' && date !== incumbent.release_date &&
      oldStatus === newStatus && (releaseCorrections || date.slice(0, 4) === incumbent.release_date.slice(0, 4))) {
    result.release_date = date;
  }
  // The public pipeline publishes a transition already certified in the
  // authoritative source. A storefront date never promotes Early Access.
  if (releaseCorrections && exactDate && date <= new Date(now).toISOString().slice(0, 10) &&
      ['announced', 'upcoming', 'coming soon', 'unreleased', 'early access'].includes(oldStatus) &&
      ['released', 'full release'].includes(newStatus) && authoritative.is_provisional === false &&
      typeof authoritative.verdict_label === 'string' && authoritative.verdict_label !== 'COMING SOON') {
    result.release_date = date;
    result.release_status = authoritative.release_status;
    result.is_provisional = false;
    result.verdict_label = authoritative.verdict_label;
  }
  return result;
}
