import { storeReleasePatch } from '../../src/lib/utils/store-release-history.mjs';
import { steamVerifiedFullRelease } from '../../src/lib/external/steam-release-evidence.mjs';

// Reuse only the exact app already returned by the bounded re-enrichment job.
// A store port alone cannot replace the original worldwide release day.
export function reconcileStoreObservation(existing, rawg, linkedApp, details, igdbRelease, now = new Date()) {
  if (!existing || !rawg || !Number.isSafeInteger(linkedApp) || linkedApp <= 0 ||
      existing.steam_app_id !== linkedApp || existing.rawg_id !== rawg?.id || !rawg.id ||
      details?.steam_appid !== linkedApp || details.type !== 'game' ||
      details.release_date?.coming_soon !== false || rawg.tba ||
      /^(cancelled|canceled|delisted|withdrawn)$/i.test(existing.release_status ?? '') ||
      ['cancelled','delisted'].includes(igdbRelease.release_status)) return {};
  const reviewed = storeReleasePatch(existing);
  const candidate = reviewed.release_date ?? rawg.released;
  if (!candidate || typeof candidate !== 'string' ||
      (igdbRelease.release_date && igdbRelease.release_date !== candidate) ||
      (igdbRelease.release_status && igdbRelease.release_status !== 'released')) return {};
  const store = steamVerifiedFullRelease(details, {appId:linkedApp, catalogueDate:candidate, now});
  if (!store.release_date) return {};
  const early = /^early[ _-]access$/i.test(existing.release_status ?? '') ||
    (!existing.release_status && existing.tags?.some(t => /^early[ _-]access$/i.test(t)));
  const graduated = early && existing.release_date && existing.release_date < candidate && rawg.released === candidate;
  const release = reviewed.release_date || graduated
    ? store : {};
  // Neither stale provider tags nor a zero-priced temporary promotion can
  // independently change an existing title's business model.
  const price = details.is_free === true && (reviewed.is_free || rawg.tags?.some(t => /^(free[ -]to[ -]play|f2p)$/i.test(t.name)))
    ? {is_free:true, monetization:'Free'}
    : details.is_free === false && details.price_overview?.final > 0 && details.price_overview?.initial > 0 &&
      !rawg.tags?.some(t => /^(free[ -]to[ -]play|f2p)$/i.test(t.name))
      ? {is_free:false, monetization:'Paid'} : {};
  return {...release,...price};
}
