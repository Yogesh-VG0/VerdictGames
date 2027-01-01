import { describe, it, expect } from 'vitest';
import { providerImageLoader, supportsProviderImageLoader } from '../image-loader';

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

it('limits phone hero substitutions to the exact Steam and Play paths',async()=>{
  const {compactGameHero}=await import('../image-loader');
  const app='https://cdn.akamai.steamstatic.com/steam/apps/3240220/';
  expect(compactGameHero(app+'library_hero.jpg')).toBe(app+'header.jpg');
  expect(compactGameHero(app+'other/library_hero.jpg')).toBeUndefined();
  expect(compactGameHero('https://play-lh.googleusercontent.com/id')).toMatch(/=w480-rw$/);
  expect(compactGameHero('https://play-lh.googleusercontent.com.example.org/id')).toBeUndefined();
});

it('keeps compact studio covers and mobile landscapes bound to their source', async () => {
  const {mobileLandscape}=await import('../image-loader');
  const src='https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/3764200/library_hero.jpg';
  expect(mobileLandscape('resident-evil-9-requiem',src)).toContain('t_screenshot_med/ar4v90.webp');
  expect(mobileLandscape('resident-evil-9-requiem',src.replace('3764200','3764201'))).toBeUndefined();
  expect(mobileLandscape('resident-evil-9-requiem',src.replace('.com/', '.com.bad/'))).toBeUndefined();
  expect(providerImageLoader({src:'https://images.igdb.com/igdb/image/upload/t_cover_big/co82c5.jpg',width:128})).toContain('/t_cover_small_2x/co82c5.webp');
});
