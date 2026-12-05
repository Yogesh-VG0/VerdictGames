import sharp from 'sharp';
import { isSteamPortraitArtwork } from '../../src/lib/utils/artwork-policy.mjs';

export async function readQualifiedSteamPortrait(appId, send = fetch) {
  if (!Number.isSafeInteger(appId) || appId < 1) return null;
  try {
    const input = JSON.stringify({ ids: [{ appid: appId }], context: { country_code: 'US' }, data_request: { include_assets: true } });
    const store = await send('https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=' + encodeURIComponent(input),
      { redirect: 'error', signal: AbortSignal.timeout(3500) });
    if (!store.ok) return null;
    const items = (await store.json()).response?.store_items;
    const item = Array.isArray(items) && items.length === 1 ? items[0] : null;
    const assets = item?.assets;
    if (item?.appid !== appId || !assets?.asset_url_format?.includes('${FILENAME}')) return null;
    const file = assets.library_capsule_2x || assets.library_capsule;
    if (typeof file !== 'string') return null;
    const url = 'https://shared.akamai.steamstatic.com/store_item_assets/' + assets.asset_url_format.replace('${FILENAME}', file);
    if (!isSteamPortraitArtwork(url, appId)) return null;
    const response = await send(url, { redirect: 'error', signal: AbortSignal.timeout(3500) });
    if (!response.ok || !/^image\/(?:jpeg|png|webp)(?:;|$)/i.test(response.headers.get('content-type') ?? '') || !response.body) return null;
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > 1_500_000) return null;
      chunks.push(chunk);
    }
    const { width, height, orientation } = await sharp(Buffer.concat(chunks), { limitInputPixels: 8_000_000 }).metadata();
    return width >= 300 && height >= 450 && width / height >= 0.5 && width / height <= 0.82 &&
      (!orientation || orientation === 1) ? url : null;
  } catch {
    return null;
  }
}
