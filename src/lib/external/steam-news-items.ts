import type { SteamNewsItem } from './steam';

export function checkedNews(items:SteamNewsItem[],appId:number){
  const seen = new Set<string>();
  const valid = items.filter(item => {
    if (item?.appid !== appId || typeof item.gid !== "string" || !item.gid.trim() ||
        seen.has(item.gid) || typeof item.title !== "string" || !item.title.trim() ||
        typeof item.contents !== "string" || !item.contents.trim() ||
        !Number.isSafeInteger(item.date) || item.date <= 0 || item.date > 8640000000000 ||
        typeof item.url !== "string" || !URL.canParse(item.url)) return false;
    const link = new URL(item.url);
    if (link.protocol !== "https:" || link.username || link.password) return false;
    seen.add(item.gid);
    return true;
  });
  if (items.length && !valid.length) throw new Error("No valid Steam news entries");
  return valid;
}
