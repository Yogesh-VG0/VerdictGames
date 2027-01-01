import type { ImageLoaderProps } from 'next/image';

// Keep the reviewed app, artwork hash and timestamp. SafeImage retries the
// original 2x source if Steam does not publish a smaller sibling.
const steamCapsule = /^https:\/\/shared\.akamai\.steamstatic\.com\/store_item_assets\/steam\/apps\/[1-9]\d*\/[a-f0-9]{40}\/library_capsule_2x\.jpg(?:\?t=\d+)?$/;

export function supportsProviderImageLoader(src: string): boolean {
  if (steamCapsule.test(src)) return true;
  try {
    const url = new URL(src);
    if (url.protocol === 'https:' && url.hostname === 'media.rawg.io') {
      return /^\/media\/(?:resize\/\d+\/(?:-|\d+)\/)?(?:games|screenshots)\/.+\.(jpg|jpeg|png|webp)$/i.test(url.pathname);
    }
    return url.protocol === 'https:' && url.hostname === 'images.igdb.com'
      && /^\/igdb\/image\/upload\/t_[a-z0-9_]+\/[a-z0-9]+\.(jpg|png|webp)$/i.test(url.pathname);
  } catch { return false; }
}

// Resize on the existing image provider's CDN instead of spending Vercel
// function CPU on thousands of catalog image transformations.
export function providerImageLoader({ src, width }: ImageLoaderProps): string {
  if (steamCapsule.test(src)) {
    // Next rounds the requested width up to the next configured breakpoint.
    return width <= 384 ? src.replace('/library_capsule_2x.jpg', '/library_capsule.jpg') : src;
  }
  if (!supportsProviderImageLoader(src)) return src;
  const url = new URL(src);
  if (url.hostname === 'media.rawg.io') {
    // RAWG does not serve every arbitrary resize width (320 returns 404).
    const size = width <= 640 ? 640 : 1280;
    url.pathname = url.pathname.replace(/^\/media\/(?:resize\/\d+\/(?:-|\d+)\/)?/, `/media/resize/${size}/-/`);
    return url.toString();
  }
  const isCover = url.pathname.includes('/t_cover_');
  const size = isCover
    ? (width <= 180 ? 'cover_small_2x' : width <= 264 ? 'cover_big' : 'cover_big_2x')
    : width <= 569 ? 'screenshot_med' : width <= 889 ? 'screenshot_big' : width <= 1280 ? 'screenshot_huge' : '1080p';
  url.pathname = url.pathname.replace(/\/t_[a-z0-9_]+\//i, `/t_${size}/`).replace(/\.(jpg|png|webp)$/i, '.webp');
  return url.toString();
}

export function heroThumbnailLoader(props: ImageLoaderProps): string {
  if (!supportsProviderImageLoader(props.src)) return props.src;
  const url = new URL(props.src);
  if (url.hostname !== 'images.igdb.com') return providerImageLoader(props);
  const base = url.pathname.includes('/t_cover_') ? 'cover_small' : 'thumb';
  const size = props.width <= 96 ? base : `${base}_2x`;
  url.pathname = url.pathname.replace(/\/t_[a-z0-9_]+\//i, `/t_${size}/`).replace(/\.(jpg|png|webp)$/i, '.webp');
  return url.href;
}

// Fit retains the original landscape composition for the CSS focal crop.
export function igdbHeroImageLoader({ src, width }: ImageLoaderProps): string {
  const url = new URL(src);
  const largeSource = /\/t_(1080p|screenshot_huge)\//.test(url.pathname);
  const variant = width <= 640 ? 'screenshot_med' : width <= 1200 ? 'screenshot_big' : largeSource && width > 1280 ? '1080p' : '720p';
  url.pathname = url.pathname.replace(/\/t_[a-z0-9_]+\//i, `/t_${variant}/`).replace(/\.(jpg|png|webp)$/i, '.webp');
  return url.href;
}

const cloudinaryHero = /^https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/c_fill,g_auto,h_1080,w_1920\/f_auto,q_auto:good\/v\d+\/verdict-games\//;

export function isCloudinaryHeroArtwork(src: string): boolean {
  return cloudinaryHero.test(src);
}

export function cloudinaryHeroImageLoader({ src, width }: ImageLoaderProps): string {
  if (!isCloudinaryHeroArtwork(src)) return src;
  const targetWidth = width <= 828 ? 832 : width <= 1280 ? 1280 : 1920;
  return src.replace('c_fill,g_auto,h_1080,w_1920', `c_fill,g_auto,h_${targetWidth * 9 / 16},w_${targetWidth}`);
}

// Reuse the exact image identity. Do not derive URLs from a game name or
// send editorial overrides to another service for resizing.
export function spotlightPreview(src: string, poster?: string) {
  if (isCloudinaryHeroArtwork(src)) {
    return src.replace('c_fill,g_auto,h_1080,w_1920/f_auto,q_auto:good', 'c_fill,g_auto,h_36,w_64/f_auto,q_30');
  }
  const small = [src, poster].find(url => url?.startsWith('https://images.igdb.com/') && supportsProviderImageLoader(url));
  return small ? heroThumbnailLoader({ src: small, width: 64 }) : undefined;
}

// Request a smaller rendition of this exact asset or storefront identity.
export function compactGameHero(src:string) {
  if (/^https:\/\/(?:cdn\.akamai|shared\.akamai)\.steamstatic\.com\/(?:store_item_assets\/)?steam\/apps\/[1-9]\d*\/library_hero\.jpg$/.test(src))
    return src.replace(/library_hero\.jpg$/, 'header.jpg');
  if (/^https:\/\/play-lh\.googleusercontent\.com\/[a-zA-Z0-9_-]+$/.test(src)) return src+'=w480-rw';
}

// Visually reviewed IGDB landscapes. Require the matching Steam app on the frame.
const mobileLandscapes: Record<string, [number,string]> = {
  "hollow-knight-silksong": [
    1030300,
    "ar4prh"
  ],
  "satisfactory": [
    526870,
    "ar57j"
  ],
  "resident-evil-9-requiem": [
    3764200,
    "ar4v90"
  ],
  "split-fiction": [
    2001120,
    "ar3me6"
  ],
  "enshrouded": [
    1203620,
    "ar6cdr"
  ],
  "hades-ii": [
    1145350,
    "ar44rv"
  ],
  "abiotic-factor": [
    427410,
    "ar3vpq"
  ]
};
export function mobileLandscape(slug:string, src?:string) {
  const item=mobileLandscapes[slug];
  if (!item || !src || !/^https:\/\/(shared|cdn)\.akamai\.steamstatic\.com\//.test(src) || !src.includes('/apps/'+item[0]+'/')) return;
  return 'https://images.igdb.com/igdb/image/upload/t_screenshot_med/'+item[1]+'.webp';
}
