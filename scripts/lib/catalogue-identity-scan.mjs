import { isLegacySharedSteamListing } from '../../src/lib/utils/steam-identity.mjs';
import { reviewedSpelling } from '../../src/lib/utils/catalogue-spelling.mjs';
import { isReviewedIgdbMismatch } from '../../src/lib/utils/reviewed-igdb-identity.mjs';
import { reviewedGameMetadata } from '../../src/lib/utils/reviewed-game-metadata.mjs';
import { editionMarker, sameTitle, sameCompany, titleKey, yearSuffix } from '../../src/lib/utils/provider-title.mjs';

// Offline identity review over a complete public snapshot. A finding is only
// "confirmed" when first-party evidence for the exact app or listing disagrees
// with the stored row. Similar names, shared ids and dates alone stay
// ambiguous. Nothing here reads a provider or changes a row.
const steamDay = value => {
  const time = typeof value === 'string' && /\d{4}$/.test(value) ? Date.parse(value + ' UTC') : NaN;
  return Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : null;
};
const days = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;

export function scanIdentities(games, { at, steam = new Map(), nintendo = new Map() }) {
  if (!Number.isFinite(Date.parse(at))) throw Error('Missing audit time');
  if (new Set(games.map(game => game.id)).size !== games.length) throw Error('Duplicate snapshot identity');
  const today = at.slice(0, 10);
  const findings = [];
  const add = (kind, game, state, detail, evidence) => findings.push({ kind, id: game.id, slug: game.slug, title: game.title, state, detail, ...(evidence && { evidence }) });

  for (const provider of ['steam_app_id', 'rawg_id', 'igdb_id']) {
    const groups = Map.groupBy(games.filter(game => game[provider] > 0), game => game[provider]);
    for (const [claim, group] of groups) {
      if (group.length < 2) continue;
      const open = group.filter(game => !(provider === 'steam_app_id'
        ? isLegacySharedSteamListing(game.slug, claim) || reviewedSpelling(game)
        : provider === 'igdb_id' && isReviewedIgdbMismatch(game.steam_app_id, claim, game.rawg_id)));
      const listing = provider === 'steam_app_id' ? steam.get(claim) : undefined;
      const owners = listing?.name ? open.filter(game => sameTitle(game.title, listing.name)) : [];
      for (const game of group) {
        const peers = group.filter(peer => peer !== game).map(peer => peer.slug).join(', ');
        if (!open.includes(game)) add('shared-' + provider, game, 'legitimate', 'Already fenced from ' + peers);
        else if (open.length < 2) add('shared-' + provider, game, 'legitimate', 'Owner of a claim whose other rows are fenced: ' + peers);
        else if (owners.length === 1 && owners[0] !== game)
          add('shared-' + provider, game, 'confirmed', `Uses ${listing.name}, which names ${owners[0].slug}`, claim);
        else if (owners.length === 1) add('shared-' + provider, game, 'legitimate', 'Named by the listing. Also used by ' + peers, claim);
        else add('shared-' + provider, game, 'ambiguous', 'Shared with ' + peers, claim);
      }
    }
  }

  // Two rows can need the year to tell same-name games apart.
  const names = Map.groupBy(games, game => titleKey(yearSuffix(game.title)?.title ?? game.title));

  for (const source of games) {
    const reviewed = reviewedGameMetadata(source);
    const game = { ...source, ...reviewed };
    const app = game.steam_app_id > 0 && !isLegacySharedSteamListing(game.slug, game.steam_app_id) ? steam.get(game.steam_app_id) : undefined;

    const suffix = yearSuffix(game.title);
    if (suffix) {
      const released = Number(game.release_date?.slice(0, 4)) || null;
      const official = app?.name && !yearSuffix(app.name) && sameTitle(app.name, suffix.title);
      if (released === suffix.year || names.get(titleKey(suffix.title)).length > 1) add('year-suffix', source, 'legitimate', 'Separates same-name releases');
      else add('year-suffix', source, official ? 'confirmed' : 'ambiguous', `Suffix ${suffix.year}, release ${released ?? 'unknown'}`, app?.name);
    }

    const marker = editionMarker(game.title);
    if (marker && game.steam_app_id > 0 && app?.name) {
      const agrees = marker === editionMarker(app.name) || app.type === 'demo';
      add('edition-app', source, agrees ? 'legitimate' : 'confirmed', `${marker} entry linked to ${app.name} (${app.type})`, game.steam_app_id);
    } else if (marker && game.steam_app_id > 0) add('edition-app', source, 'ambiguous', marker + ' entry with a Steam app');
    if (app?.type && app.type !== 'game')
      add('steam-type', source, app.type === 'demo' || app.type === 'dlc' ? 'confirmed' : 'ambiguous', `Steam lists this app as ${app.type}`, game.steam_app_id);

    if (app?.developers?.length && game.developer) {
      const credited = app.developers.some(name => sameCompany(name, game.developer));
      const publishes = app.publishers?.some(name => sameCompany(name, game.developer));
      // A studio can rename, merge or credit a subsidiary. Only a developer
      // that Steam lists solely as publisher is a proven role error.
      if (!credited) add('developer-role', source, publishes ? 'confirmed' : 'ambiguous',
        `Stored ${game.developer}. Steam credits ${app.developers.join(', ')}`, game.steam_app_id);
    }

    const early = String(game.release_status ?? '').replace(/[-_]/g, ' ').toLowerCase();
    const tagged = game.tags?.some(tag => /^early[ _-]access$/i.test(tag));
    if (app && tagged && !early) {
      const day = steamDay(app.date);
      if (app.ea) add('early-access', source, 'confirmed', 'Still in Early Access without a stored status', game.steam_app_id);
      else if (day && day <= today && !app.coming)
        add('early-access', source, 'confirmed', days(day, game.release_date ?? day) > 1
          ? `Full release ${day}. Stored first-playable day ${game.release_date}` : `Full release ${day} without a stored status`, game.steam_app_id);
      else add('early-access', source, 'ambiguous', 'No exact Steam day', game.steam_app_id);
    }
    if (game.release_date > today && game.steam_total_count > 0 && early !== 'early access')
      add('future-release', source, app && !app.coming && !app.ea ? 'confirmed' : 'ambiguous', `Reviews exist before ${game.release_date}`, game.steam_app_id);

    const listing = nintendo.get(source.id);
    if (listing && (listing.switch2 || listing.switch1)) {
      const platforms = game.platforms ?? [];
      const missing = listing.switch2 && !platforms.includes('Nintendo Switch 2');
      const extra = listing.switch2 && listing.switch1 === false && platforms.includes('Nintendo Switch');
      add('switch-edition', source, missing || extra ? 'confirmed' : 'legitimate',
        extra ? 'Switch 2 only' : missing ? 'Also sold for Switch 2' : 'Matches Nintendo listings');
    }
  }
  return findings.sort((a, b) => a.kind.localeCompare(b.kind) || a.state.localeCompare(b.state) || a.slug.localeCompare(b.slug));
}

export function summarise(findings) {
  const table = {};
  for (const { kind, state } of findings) {
    table[kind] ??= { confirmed: 0, legitimate: 0, ambiguous: 0 };
    table[kind][state]++;
  }
  return table;
}
