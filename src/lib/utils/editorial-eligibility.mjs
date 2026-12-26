import { isPublicContentAllowed } from './public-safety.mjs';
import { isUpcomingSnapshot } from '../external/rawg-snapshot.mjs';
import { resolveReleaseTiming, selectIgdbTiming } from './release-timing.ts';

const unreleased = new Set(['announced', 'coming soon', 'upcoming', 'unreleased', 'tba', 'cancelled', 'canceled', 'delisted']);
const released = new Set(['released', 'full release']);
// Published 1.0 launches for legacy rows that retained an Early Access tag.
// Match the Steam app, title and captured date. Explicit lifecycle still wins.
const verifiedLaunches = new Map([
  [588650, { title: 'dead cells', date: '2018-08-07' }], // https://track.dead-cells.com/products
  [646570, { title: 'slay the spire', date: '2019-01-23', catalogueDate: '2019-01-22' }], // https://www.megacrit.com/news/2026-1-22-neowsletter-issue-18/
  [1794680, { title: 'vampire survivors', date: '2022-10-20' }], // https://store.steampowered.com/app/1794680/
]);
const coOp = ['co op', 'online co op', 'local co op', 'co op campaign', 'co operative'];
const multiplayer = ['multiplayer', 'local multiplayer', 'online multiplayer', 'pvp', 'massively multiplayer', 'mmo', ...coOp];
const strategy = ['city builder', 'base building', 'colony sim', '4x', 'grand strategy', 'rts', 'real time strategy', 'turn based strategy', 'real time tactics', 'turn based tactics', 'wargame'];
const minigameStrategy = ['deckbuilding', 'deck building', 'deckbuilder', 'deck builder', 'roguelike deckbuilder', 'card game', 'action roguelike'];
const curatedThemeCorrections = {
  // The store descriptions for 420 and 1182620 emphasize combat and
  // interactive fiction respectively. Puzzle tags alone overstate their fit.
  'puzzle-adventures': ['half-life-2-episode-two', 'impostor-factory'],
  'best-action-rpgs': ['vampire-survivors', 'clair-obscur-expedition-33', 'dredge'],
  'best-horror-games': ['dispatch'],
  'best-multiplayer-experiences': ['half-life-2'],
  'best-roguelikes-roguelites': ['pac-man-championship-edition-dx'],
  'top-open-world-adventures': ['i-am-your-beast', 'dishonored'],
  'essential-metroidvanias': ['antichamber', 'bloodstained-curse-of-the-moon'],
  'sci-fi-epics': ['dishonored', 'marvels-spider-man-remastered'],
  'survival-horror-essentials': ['the-walking-dead-season-1'],
  'best-strategy-builder-games': ['balatro', 'cult-of-the-lamb', 'the-werecleaner'],
  'best-strategy-games': ['balatro', 'cult-of-the-lamb', 'the-werecleaner'],
};
const normalize = value => String(value ?? '').trim().toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ');
export const hasEditorialContract = slug => Object.hasOwn(contracts, slug) || /^most-wanted-\d{4}$/.test(slug);
// PostgREST sends date strings while the scheduler's Postgres driver returns Date objects.
const releaseDay = value => typeof value === 'string' ? value.slice(0, 10)
  : value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString().slice(0, 10) : '';

// Entries are [score, review floor, years since launch, thematic evidence].
// Stored tags are classification evidence. Official mode confirmations are
// appended during normal enrichment whenever the existing IGDB match has them.
const contracts = {
  'best-single-player-rpgs': [78, 20, 4, (genre, tag, any) =>
    genre('rpg') && tag('singleplayer', 'single player')
      && any('crpg', 'jrpg', 'action rpg', 'character customization', 'party based rpg', 'turn based combat')
      && !any('massively multiplayer', 'mmo', 'mmorpg', 'battle royale')],
  'best-co-op-games': [74, 20, 4, (_genre, tag) => tag(...coOp)],
  'best-horror-games': [72, 20, 5, (_genre, tag, any) => tag('survival horror', 'psychological horror', 'lovecraftian')
    || (any('horror') && tag('dark', 'supernatural', 'gore', 'fear') && !any('puzzle platformer', 'cozy', 'relaxing'))],
  'best-strategy-builder-games': [76, 20, 5, (genre, tag, any) =>
    genre('strategy', 'simulation') && tag(...strategy, 'automation', 'factory building', 'tower defense')
      && !any(...minigameStrategy)],
  'best-story-driven-adventures': [78, 20, 4, (genre, tag, any) =>
    (genre('adventure', 'rpg') || tag('visual novel', 'interactive fiction'))
      && any('story rich', 'choices matter', 'narrative', 'visual novel', 'interactive fiction')],
  'best-indie-under-20-hours': [80, 20, 0, (_genre, tag, any, row) =>
    any('indie') && row.hltb_main > 0 && row.hltb_main <= 20 && tag('singleplayer', 'single player')],
  'best-competitive-multiplayer': [72, 20, 5, (_genre, _tag, any) =>
    any('pvp', 'competitive', 'esports', 'battle royale', 'moba', 'arena shooter') && any(...multiplayer)],
  'best-deckbuilders-turn-based': [76, 20, 5, (_genre, _tag, any) =>
    any('deckbuilder', 'deckbuilding', 'roguelike deckbuilder', 'card game', 'turn based combat', 'turn based tactics', 'turn based strategy')],
  'hidden-gems-since-2024': [82, 20, 0, (_genre, _tag, _any, row) =>
    row.release_date >= '2024-01-01' && row.review_count < 1000],
  'sci-fi-epics': [78, 50, 0, (_genre, _tag, any, row) =>
    any('sci fi', 'science fiction', 'cyberpunk', 'space opera') && any('adventure', 'rpg', 'story rich', 'open world')
    && (row.hltb_main >= 10 || any('open world', 'space opera') || any('story rich') && any('shooter', 'cyberpunk', 'space'))],
  'best-platformers': [78, 50, 0, (_genre, _tag, any) =>
    any('platformer', '2d platformer', '3d platformer', 'precision platformer', 'puzzle platformer', 'collectathon')],
  'best-roguelikes-roguelites': [78, 50, 0, (_genre, _tag, any) =>
    any('roguelike', 'roguelite', 'rogue like', 'rogue lite', 'roguevania', 'roguelike deckbuilder')],
  'critics-and-players-2026': [80, 100, 0, (_genre, _tag, _any, row) =>
    row.release_date.startsWith('2026-') && (row.critic_source_count ?? 0) >= 1 && (row.critic_score ?? 0) >= 80],
  'puzzle-adventures': [80, 100, 0, (genre, tag, any) =>
    (genre('puzzle') || tag('puzzle platformer')) && any('adventure', 'exploration', 'story rich')],
  'critically-acclaimed-2024': [80, 50, 0, (_genre, _tag, _any, row) =>
    row.release_date.startsWith('2024-') && (row.critic_source_count ?? 0) >= 1 && (row.critic_score ?? 0) >= 80],
  'best-multiplayer-experiences': [76, 50, 0, (_genre, _tag, any) => any(...multiplayer)],
  'survival-horror-essentials': [76, 50, 0, (_genre, tag, any) =>
    tag('survival horror') || (any('horror', 'psychological horror') && tag('survival', 'resource management'))],
  'best-strategy-games': [78, 50, 0, (genre, tag, any) => genre('strategy') && tag(...strategy, 'tower defense')
    && !any(...minigameStrategy)],
  'top-open-world-adventures': [78, 50, 0, (genre, tag) =>
    tag('open world') && (genre('adventure', 'action', 'rpg') || tag('exploration', 'action adventure', 'action rpg'))
      && !genre('sports', 'racing', 'strategy')],
  'essential-metroidvanias': [78, 50, 0, (_genre, tag, any) =>
    tag('metroidvania') && any('platformer', '2d platformer', 'action adventure', 'exploration', 'nonlinear', 'non linear')],
  'hidden-indie-gems': [84, 20, 0, (_genre, _tag, any, row) => any('indie') && row.review_count < 500],
  'cozy-games-to-unwind': [76, 50, 0, (_genre, tag, any) =>
    tag('cozy', 'relaxing', 'wholesome', 'farming sim', 'life sim') && !any('horror', 'survival horror', 'pvp')],
  'best-action-rpgs': [80, 50, 0, (genre, tag) => genre('rpg')
    && (tag('action rpg') || (genre('action') && tag('souls like', 'soulslike', 'real time combat')))],
};

export const EDITORIAL_GAME_COLUMNS = 'id,slug,title,description,cover_image,genres,tags,release_date,release_status,is_provisional,verdict_label,score,review_count,confidence,critic_score,critic_source_count,hltb_main,rawg_id,steam_app_id';
export const EDITORIAL_UPCOMING_SNAPSHOT_KEY = 'discovery:rawg:upcoming:v1';
export const ANNUAL_LIST_TARGET = 12;

export function editorialAnticipation(payload) {
  const rows = isUpcomingSnapshot(payload) && payload.complete && payload.count === payload.results.length ? payload.results : [];
  return new Map(rows.filter(row => !row.tba && row.released && row.added >= 100)
    .map(row => [row.id, { date: row.released, interest: row.added }]));
}

export function matchesEditorialAnticipation(game, anticipation) {
  const day = releaseDay(game.release_date);
  const signal = anticipation.get(game.rawg_id);
  return Boolean(signal && (game.releaseTiming && game.releaseTiming.precision !== 'tba' || day && signal.date === day));
}

// Both readers must see every IGDB claim for the selected games, even
// those without dates. A second claim makes picking first or last unsafe.
export function annualSourceEvidence(sources) {
  const byGame = new Map();
  for (const source of sources) {
    const { game_id, source_game_id, provider_id, release_dates } = source;
    const matches = Number.isSafeInteger(provider_id) && provider_id > 0 &&
      source_game_id === String(provider_id);
    byGame.set(game_id, matches && !byGame.has(game_id)
      ? { id: provider_id, release_dates } : undefined);
  }
  return byGame;
}

export function annualReleaseTiming(row, source, rawDate) {
  if (!source || source.id !== row.igdb_id || !Array.isArray(source.release_dates)) return undefined;
  const date = rawDate || releaseDay(row.release_date);
  const timing = selectIgdbTiming(source.release_dates, date || undefined);
  return timing && timing.precision !== 'tba' ? timing : undefined;
}

function annualWindowIsUpcoming(timing, year, today) {
  if (timing.precision === 'tba' || timing.value.slice(0, 4) !== year) return false;
  if (timing.precision === 'day') return timing.value > today;
  if (timing.precision === 'month') return timing.value >= today.slice(0, 7);
  if (timing.precision === 'quarter') return Number(year) > Number(today.slice(0, 4))
    || Number(timing.value.slice(-1)) >= Math.ceil(Number(today.slice(5, 7)) / 3);
  return year >= today.slice(0, 4);
}

export function selectEditorialIds(rankedIds, appearances, limit = 12) {
  const distinct = [...new Set(rankedIds)];
  const lessRepeated = distinct.filter(id => (appearances.get(id) ?? 0) < 3);
  const preferred = new Set(lessRepeated);
  return [...lessRepeated, ...distinct.filter(id => !preferred.has(id))].slice(0, limit);
}

// Prefer a varied set of reviewed puzzle mechanics after the ordinary
// quality and visibility gates. Keep the rest of the ranked pool as reserves.
const puzzlePicks = new Set([
  'portal-2', 'cube-escape-collection', 'inside', 'the-case-of-the-golden-idol',
  'monument-valley', 'tangle-tower', 'the-room-4-old-sins', 'the-past-within',
  'the-swapper', 'chants-of-sennaar', 'machinarium', 'cocoon',
]);

export function compareEditorialGames(slug, a, b, anticipation = new Map()) {
  const score = row => ((row.score ?? 0) * (row.review_count ?? 0) + 15_000) / ((row.review_count ?? 0) + 200);
  const players = (b.current_players ?? 0) - (a.current_players ?? 0);
  const reviews = (b.review_count ?? 0) - (a.review_count ?? 0);
  const quality = score(b) - score(a);
  const stable = () => a.id.localeCompare(b.id);
  if (/^most-wanted-\d{4}$/.test(slug)) return (anticipation.get(b.rawg_id)?.interest ?? 0) - (anticipation.get(a.rawg_id)?.interest ?? 0)
      || releaseDay(a.release_date).localeCompare(releaseDay(b.release_date)) || stable();
  if (slug === 'puzzle-adventures')
    return Number(puzzlePicks.has(b.slug)) - Number(puzzlePicks.has(a.slug)) || quality || stable();
  if (slug === 'best-competitive-multiplayer') return players || quality || stable();
  if (slug === 'hidden-gems-since-2024' || slug === 'hidden-indie-gems') return quality || -reviews || stable();
  return quality || reviews || players || stable();
}

/** @param {string} slug @param {Record<string, any>} row @param {string} [today] */
export function editorialExclusion(slug, row, today = new Date().toISOString().slice(0, 10)) {
  const annual = /^most-wanted-(\d{4})$/.exec(slug);
  const rule = Object.hasOwn(contracts, slug) ? contracts[slug] : undefined;
  if (!annual && !rule) return null;
  if (Object.hasOwn(curatedThemeCorrections, slug) && curatedThemeCorrections[slug].includes(row.slug)) {
    return 'reviewed thematic mismatch';
  }
  const genres = new Set((row.genres ?? []).map(normalize));
  const tags = new Set((row.tags ?? []).map(normalize));
  const genre = (...values) => values.some(value => genres.has(value));
  const tag = (...values) => values.some(value => tags.has(value));
  const any = (...values) => genre(...values) || tag(...values);
  const status = normalize(row.release_status);
  const date = releaseDay(row.release_date);
  if (!row.title || !row.cover_image || !isPublicContentAllowed(row)) return 'catalogue visibility or artwork';
  if (any('utilities', 'software', 'game development', 'audio production', 'design & illustration', 'dlc', 'soundtrack')
    || /(?:soundpad|soundtrack|season pass|expansion pass|dlc pack|remaster collection)\s*$/i.test(row.title)) return 'supplemental content or software';
  if (annual) {
    const timing = row.releaseTiming ?? resolveReleaseTiming(date, { upcoming: true });
    if (!annualWindowIsUpcoming(timing, annual[1], today) || !row.releaseTiming && timing.precision !== 'day') return 'outside the verified annual window';
    if (released.has(status) || ['cancelled', 'canceled', 'delisted', 'early access', 'tba'].includes(status) || any('early access')) return 'incompatible lifecycle';
    return row.rawg_id > 0 && ['announced', 'coming soon', 'unreleased', 'upcoming'].includes(status) ? null : 'missing explicit upcoming evidence';
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) return 'missing dated release evidence';

  const launch = verifiedLaunches.get(row.steam_app_id);
  const verifiedLegacyLaunch = !status && launch && launch.title === normalize(row.title)
    && launch.date <= today && (launch.date === date || launch.catalogueDate === date);
  if (date > today || unreleased.has(status) || status === 'early access'
    || (!released.has(status) && (row.is_provisional || row.verdict_label === 'COMING SOON'
      || (any('early access') && !verifiedLegacyLaunch)))) return 'full release required';
  const [score, reviews, years, matches] = rule;
  if (years && date < String(Number(today.slice(0, 4)) - years) + today.slice(4)) return 'outside the editorial release window';
  if ((row.score ?? 0) < score || (row.review_count ?? 0) < reviews
    || ((row.confidence ?? 0) < 0.2 && !((row.critic_source_count ?? 0) > 0 && (row.critic_score ?? 0) >= 80))) return 'insufficient review evidence';
  return matches(genre, tag, any, { ...row, release_date: date }) ? null : 'insufficient genre, mode or playtime evidence';
}

export function withVerifiedEditorialModes(tags, modes) {
  const labels = { 'single player': 'Singleplayer', multiplayer: 'Multiplayer', 'co operative': 'Co-op', cooperative: 'Co-op' };
  return [...new Set([...tags, ...(modes ?? []).map(mode => Object.hasOwn(labels, normalize(mode.name)) ? labels[normalize(mode.name)] : null).filter(Boolean)])];
}
