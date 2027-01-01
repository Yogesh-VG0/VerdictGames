import { editionMarker } from '../utils/provider-title.mjs';
import { disputedSteamEdition } from '../utils/steam-identity.mjs';
import { isPublicRawgContentAllowed, hasSteamAdultOnlyDescriptor } from '../utils/public-safety.mjs';
import { igdbVerifiedReleaseFields } from './igdb-record.mjs';
import { matchedIgdbArtwork } from '../utils/artwork-policy.mjs';
import { storeReleasePatch } from '../utils/store-release-history.mjs';
import { steamVerifiedFullRelease } from './steam-release-evidence.mjs';
import { reviewedGameMetadata } from '../utils/reviewed-game-metadata.mjs';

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
  // A historic community tag alone is also stale when the two providers
  // confirm the existing date. An explicit early-access state still needs
  // evidence of a later launch.
  const graduated = early && existing.release_date && rawg.released === candidate &&
    (existing.release_date < candidate || (!existing.release_status && existing.release_date === candidate));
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

// Require explicit product evidence for a linked Steam app before importing
// it. A provider outage defers the refresh rather than clearing existing data.
export function admissionFailure(rawg, appId, steam) {
  if (!Number.isSafeInteger(rawg?.id) || rawg.id <= 0 || typeof rawg.name !== 'string' || !rawg.name.trim() ||
      !isPublicRawgContentAllowed({ ...rawg, description: rawg.description_raw || rawg.description || '' }))
    return 'Provider detail is ineligible for the public catalogue.';
  if (!appId) return null;
  if (steam?.steam_appid !== appId || steam.type !== 'game' || steam.fullgame?.appid)
    return 'Steam did not confirm a standalone game with this AppID.';
  // An itch.io page or demo must not claim the commercial app's evidence.
  if ((rawg.id===disputedSteamEdition.rawg && appId===disputedSteamEdition.app) ||
      (editionMarker(rawg.name) && editionMarker(rawg.name) !== editionMarker(steam.name)))
    return 'This provider entry is a separate edition from the linked Steam game.';
  if (hasSteamAdultOnlyDescriptor(steam, appId)) return 'Steam classifies this title as adult-only.';
  return null;
}

export function confirmedIgdb(existing, rawg, appId, candidate) {
  return matchedIgdbArtwork(candidate, {
    igdbId: existing?.igdb_id, steamAppId: appId, title: rawg.name, releaseDate: rawg.released,
    developer: rawg.developers?.[0]?.name, publisher: rawg.publishers?.[0]?.name, requireCompanies: true,
  });
}

function exactDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0,10) === value ? value : null;
}

// Both importers must make the same decision even if a platform launches
// later, an old tag persists or the current provider omits a date.
export function catalogueRelease(existing, rawg, linkedApp, steam, confirmed, now = new Date()) {
  const previous = exactDay(existing?.release_date);
  const status = String(existing?.release_status || '').trim().toLowerCase().replace(/[-_]/g,' ');
  const knownFull = status === 'released' || status === 'full release';
  const igdb = igdbVerifiedReleaseFields(confirmed, now, existing?.release_status);
  const observed = reconcileStoreObservation(existing, rawg, linkedApp, steam, igdb, now);
  const result = (date, state) => ({ release_date: date, ...(state && {release_status: state}) });
  let fields;
  if (['cancelled','canceled','delisted','withdrawn'].includes(status)) fields = result(previous);
  else if (observed.release_date) fields = result(observed.release_date,'released');
  else if (knownFull && previous) fields = result(previous);
  else if (['cancelled','delisted'].includes(igdb.release_status)) fields = result(previous,igdb.release_status);
  else if (status === 'early access' || (!status && existing?.tags?.some(t => /^early[ _-]access$/i.test(t)))) {
    // A status without a precise day cannot turn the first playable day
    // into a full release. A partial transition needs another observation.
    const transition = protectIgdbMilestones(existing, {...igdb, igdb_id:confirmed?.id}, confirmed);
    fields = transition.release_status === 'released' && !rawg.tba && rawg.released === transition.release_date
      ? result(transition.release_date, 'released') : result(previous, igdb.release_status === 'early_access' ? 'early_access' : undefined);
  } else if (igdb.release_status) fields = result(igdb.release_date ?? (igdb.release_status === 'released' ? null : previous),igdb.release_status);
  else {
    const tags = [...(rawg.tags ?? []), ...(rawg.genres ?? [])].map(t => t.name);
    const date = exactDay(rawg.released);
    const verified = rawg.tba || !date ? {} : steamVerifiedFullRelease(steam, {
      appId: linkedApp, currentStatus: existing?.release_status, catalogueDate: date, tags, now,
    });
    fields = result(verified.release_date ?? (knownFull || rawg.tba ? previous : date ?? previous),verified.release_status);
  }
  return { fields, observed, knownFull };
}

// Only an exact full day can replace a first-playable day. A later port,
// cancelled estimate or partial response cannot reset an accepted milestone.
export function protectIgdbMilestones(existing, record, source) {
  const status = String(existing.release_status ?? '').toLowerCase().replace(/[-_]/g,' ');
  const previous = { release_status: existing.release_status, release_date: existing.release_date };
  if (['cancelled','canceled','delisted','withdrawn'].includes(status)) return previous;
  if (['released','full release'].includes(status) && (existing.release_date || record.release_status !== 'released')) return previous;
  const early = status === 'early access' || (!status && existing.tags?.some(t => /^early[ _-]access$/i.test(t)));
  if (early && !['cancelled','delisted'].includes(record.release_status)) {
    const full = exactDay(record.release_date);
    const stored = existing.release_date instanceof Date
      ? existing.release_date.toISOString().slice(0,10) : exactDay(existing.release_date);
    if (record.release_status !== 'released' || !full || (stored && stored >= full)) return previous;
    // A legacy row can lack its first playable day. Require the provider's
    // own day-precision release pair on the same identity in that case.
    if (!stored) {
      if (!source?.id || source.id !== record.igdb_id || !Array.isArray(source.release_dates)) return previous;
      const days = source.release_dates.filter(item => item?.date_format?.format === 'YYYYMMDD' &&
        Number.isSafeInteger(item.date) && item.date > 0 && item.date < 8640000000000)
        .map(item => ({ status:String(item.status?.name ?? '').toLowerCase().replace(/[-_]/g,' '),
          day:new Date(item.date*1000).toISOString().slice(0,10) }));
      if (!days.some(item => item.status === 'early access' && item.day < full) ||
          !days.some(item => item.status === 'full release' && item.day === full)) return previous;
    }
  }
  return { release_date:record.release_date || existing.release_date, release_status:record.release_status || existing.release_status };
}
/** @param {Array<{name:string}> | null} [observedModes] */
export function preserveRefreshEvidence(patch, previous, observedModes) {
  delete patch.slug;
  delete patch.featured;
  delete patch.trending;
  delete patch.current_players;
  delete patch.players_updated_at;
  delete patch.peak_players_24h;
  delete patch.momentum;
  // Omission during a partial provider response does not withdraw metadata.
  for (const key of ['genres','platforms','tags','screenshots','developer','publisher','cover_image',
    'header_image','trailer_url','trailer_thumbnail','igdb_url','igdb_rating','igdb_summary','website_url',
    'wikipedia_url','wikipedia_excerpt','metacritic_url','reddit_url','play_store_url','rawg_metacritic','rawg_rating']) {
    const value = patch[key];
    if (value == null || (typeof value === 'string' && !value.trim()) ||
        (Array.isArray(value) && !value.length)) delete patch[key];
  }
  if (!patch.cover_image) delete patch.media_source;
  // A partial platform response must not undo a reviewed edition correction.
  // A pending correction can already contain valid ports. Never narrow its
  // stored list on a partial observation. Only keep provider-supplied values.
  if (Array.isArray(previous.platforms) && Array.isArray(patch.platforms)) {
    const reviewed = reviewedGameMetadata(previous).platforms;
    if (reviewed?.length) {
      const settled = reviewed.length === previous.platforms.length &&
        reviewed.every(platform => previous.platforms.includes(platform));
      const removes = previous.platforms.some(platform => !patch.platforms.includes(platform));
      const checked = reviewedGameMetadata({ ...previous, platforms:patch.platforms }).platforms;
      const incomplete = reviewed.some(platform => !patch.platforms.includes(platform));
      const conflicts = !checked || patch.platforms.some(platform =>
        !checked.includes(platform) && (settled || removes || !previous.platforms.includes(platform)));
      if (conflicts || ((settled || removes) && incomplete)) delete patch.platforms;
    }
  }
  // Partial provider tags can replace the ordinary tags without erasing
  // explicit modes observed on an earlier visit to the same edition.
  if (!observedModes?.length && Array.isArray(patch.tags) && Array.isArray(previous.tags)) {
    const modes = previous.tags.filter(tag => typeof tag === 'string' && /^(single[ _-]?player|multi[ _-]?player|co[ _-]?op)$/i.test(tag));
    const key = tag => String(tag).toLowerCase().replace(/[ _-]/g, '');
    const present = new Set(patch.tags.map(key));
    for (const mode of modes) {
      if (!present.has(key(mode))) {
        patch.tags = [...patch.tags, mode];
        present.add(key(mode));
      }
    }
  }
  if (previous.tags?.some(tag => /^early[ _-]access$/i.test(tag)) && !previous.release_status &&
      !patch.release_status && !patch.tags?.some(tag => /^early[ _-]access$/i.test(tag))) delete patch.tags;
  // Never replace a measured review pool with a provider fallback. Treat
  // score components and the public verdict as one observation.
  if ((Object.hasOwn(patch, 'score_source') && patch.score_source == null) ||
      (previous.steam_total_count > 0 && !(patch.steam_total_count > 0))) {
    // A partial metadata update cannot earn a full refresh or replace the
    // provider inputs underpinning the last measured verdict.
    for (const key of ['last_enriched_at','enrichment_sources','igdb_rating','rawg_metacritic','rawg_rating'])
      delete patch[key];
    for (const key of ['steam_total_count','steam_positive_count','steam_rating_label','user_score',
      'score','verdict_score','verdict_summary','verdict_label','review_count','confidence','is_provisional',
      'community_score','critic_score','critic_source_count','score_source','pros','cons']) delete patch[key];
  }
}
