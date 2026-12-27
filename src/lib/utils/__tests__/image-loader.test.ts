import { describe, it, expect } from 'vitest';
import { providerImageLoader, screenshotThumbnail, supportsProviderImageLoader } from '../image-loader';

describe('provider-side responsive images', () => {
  it('bounds RAWG images at the provider without stacking resize paths', () => {
    const image = 'https://media.rawg.io/media/games/734/art.jpg';
    expect(supportsProviderImageLoader(image)).toBe(true);
    const resized = providerImageLoader({ src: image, width: 500 });
    expect(providerImageLoader({ src: image, width: 256 })).toContain('/resize/640/-/');
    expect(resized).toBe('https://media.rawg.io/media/resize/640/-/games/734/art.jpg');
    expect(providerImageLoader({ src: resized, width: 1920 })).toBe('https://media.rawg.io/media/resize/1280/-/games/734/art.jpg');
    expect(supportsProviderImageLoader(image.replace('media.rawg.io', 'media.rawg.io.example.com'))).toBe(false);
  });
  it('uses the small Steam poster for cards without changing the app, artwork hash or timestamp', () => {
    const poster = 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/4084710/442a7a88ce56547b328c32a66b24f511f166f01e/library_capsule_2x.jpg?t=1796401127';
    expect(supportsProviderImageLoader(poster)).toBe(true);
    expect(providerImageLoader({ src: poster, width: 384 })).toBe(poster.replace('_2x.jpg', '.jpg'));
    expect(providerImageLoader({ src: poster, width: 640 })).toBe(poster);
    for (const source of [poster.replace('steamstatic.com', 'steamstatic.com.invalid'),
      poster.replace('capsule_2x', 'hero'), poster + '&signature=abc', poster.replace('442a', '')]) {
      expect(supportsProviderImageLoader(source)).toBe(false);
      expect(providerImageLoader({ src: source, width: 256 })).toBe(source);
    }
  });
  const src = 'https://images.igdb.com/igdb/image/upload/t_cover_big_2x/co82c5.jpg';
  it('serves smaller WebP covers while retaining retina resolution', () => {
    expect(providerImageLoader({ src, width: 256 })).toContain('/t_cover_big/co82c5.webp');
    expect(providerImageLoader({ src, width: 512 })).toContain('/t_cover_big_2x/co82c5.webp');
  });
  it('sizes landscape artwork separately and leaves other hosts unchanged', () => {
    expect(providerImageLoader({ src: src.replace('t_cover_big_2x', 't_screenshot_big'), width: 500 })).toContain('/t_screenshot_med/');
    const other = src.replace('images.igdb.com', 'example.com');
    expect(supportsProviderImageLoader(other)).toBe(false);
    expect(providerImageLoader({ src: other, width: 500 })).toBe(other);
  });
});

describe('fixed screenshot tabs', () => {
  const origin = 'https://images.igdb.com/igdb/image/upload/';
  it('keeps the exact screenshot ID across common landscape sources', () => {
    for (const rendition of ['720p', '1080p', 'screenshot_big', 'screenshot_huge', 'screenshot_med']) {
      expect(screenshotThumbnail(origin + 't_' + rendition + '/scoqi1.jpg')).toBe(origin + 't_logo_med/scoqi1.webp');
    }
  });
  it('accepts legacy hash IDs only on explicit screenshot paths', () => {
    const id = 'vc9g72u1x287dvabgx7c';
    expect(screenshotThumbnail(origin + 't_screenshot_big/' + id + '.jpg')).toBe(origin + 't_logo_med/' + id + '.webp');
    expect(screenshotThumbnail(origin + 't_720p/' + id + '.jpg')).toBeUndefined();
  });
  it('leaves unrelated formats, origins, queries and artwork untouched', () => {
    const src = origin + 't_720p/scoqi1.webp';
    for (const other of [src + '?t=1', src + '#x', src.replace('scoqi1','aroqi1'),
      src.replace('igdb.com','igdb.com.invalid'), src.replace('720p','cover_big'), src.replace('sc','../sc')]) {
      expect(screenshotThumbnail(other)).toBeUndefined();
    }
  });
});
