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
// The editors' core for each collection. A core pick still has to pass every
// visibility, release, score and review check below. It only settles the theme
// (stored tags are often thin) and the lifecycle of games whose old Early
// Access tag outlived their full release. Everything else fills by rule.
const indieOrder = ['undertale', 'cuphead', 'inscryption', 'celeste', 'hotline-miami', 'gris', 'papers-please', 'katana-zero', 'inside', 'limbo', 'what-remains-of-edith-finch', 'bastion'];
const editorialCore = {
  'best-indie-under-20-hours': indieOrder,
  'best-action-rpgs': ['elden-ring', 'hades', 'the-witcher-3-wild-hunt', 'dark-souls-iii', 'cyberpunk-2077', 'diablo-ii-resurrected', 'nierautomata-game-of-the-yorha-edition', 'dark-souls-remastered', 'dragons-dogma-dark-arisen', 'monster-hunter-world', 'the-elder-scrolls-v-skyrim-special-edition'],
  'best-single-player-rpgs': ['baldurs-gate-iii', 'clair-obscur-expedition-33', 'kingdom-come-deliverance-ii', 'metaphor-refantazio', 'persona-3-reload', 'like-a-dragon-infinite-wealth', 'sea-of-stars', 'trails-in-the-sky-1st-chapter'],
  'best-co-op-games': ['it-takes-two', 'deep-rock-galactic', 'left-4-dead-2', 'portal-2', 'valheim', 'split-fiction', 'lethal-company', 'dont-starve-together', 'helldivers-2', 'overcooked-2'],
  'best-competitive-multiplayer': ['dota-2', 'rocket-league', 'tom-clancys-rainbow-six-siege', 'apex-legends', 'team-fortress-2', 'counter-strike-2', 'street-fighter-6', 'tekken-8', 'age-of-empires-ii-definitive-edition', 'marvel-rivals'],
  'best-horror-games': ['phasmophobia', 'outlast', 'dead-space-2', 'alien-isolation', 'resident-evil-2', 'amnesia-the-dark-descent', 'silent-hill-2', 'resident-evil-4', 'resident-evil-7-biohazard', 'resident-evil-village'],
  'best-strategy-games': ['sid-meiers-civilization-v', 'crusader-kings-iii', 'xcom-2', 'frostpunk', 'rimworld', 'factorio', 'stellaris', 'cities-skylines', 'age-of-empires-ii-definitive-edition', 'into-the-breach', 'total-war-warhammer-iii'],
  'best-story-driven-adventures': ['disco-elysium', 'life-is-strange', 'detroit-become-human', 'firewatch', 'what-remains-of-edith-finch', 'the-walking-dead-season-1', 'slay-the-princess', 'undertale', 'to-the-moon', 'outer-wilds'],
  'best-roguelikes-roguelites': ['hades', 'dead-cells', 'slay-the-spire', 'risk-of-rain-2', 'enter-the-gungeon', 'the-binding-of-isaac-rebirth', 'vampire-survivors', 'balatro', 'hades-ii'],
  'best-platformers': ['celeste', 'hollow-knight', 'ori-and-the-will-of-the-wisps', 'cuphead', 'inside', 'super-mario-odyssey', 'a-hat-in-time', 'rayman-legends', 'super-meat-boy', 'shovel-knight-treasure-trove'],
  'essential-metroidvanias': ['hollow-knight', 'ori-and-the-blind-forest-definitive-edition', 'ori-and-the-will-of-the-wisps', 'dead-cells', 'blasphemous', 'bloodstained-ritual-of-the-night', 'ender-lilies-quietus-of-the-knights', 'guacamelee-2', 'metroid-dread', 'prince-of-persia-the-lost-crown', 'animal-well'],
  'cozy-games-to-unwind': ['stardew-valley', 'unpacking', 'a-short-hike', 'dorfromantik', 'powerwash-simulator', 'animal-crossing-new-horizons', 'spiritfarer', 'slime-rancher', 'toem', 'coffee-talk', 'abzu'],
  'top-open-world-adventures': ['the-legend-of-zelda-breath-of-the-wild', 'red-dead-redemption-2', 'the-witcher-3-wild-hunt', 'elden-ring', 'grand-theft-auto-v', 'cyberpunk-2077', 'ghost-of-tsushima', 'the-elder-scrolls-v-skyrim-special-edition', 'subnautica'],
  'sci-fi-epics': ['mass-effect-legendary-edition', 'titanfall-2', 'deus-ex-human-revolution-directors-cut', 'cyberpunk-2077', 'no-mans-sky', 'outer-wilds', 'half-life-2', 'half-life-alyx'],
};
export const isEditorialCore = (list, slug) => Boolean(editorialCore[list]?.includes(slug));
// Near-duplicates folded into one stronger collection. Old links redirect.
export const RETIRED_COLLECTIONS = Object.freeze({
  'best-strategy-builder-games': 'best-strategy-games',
  'survival-horror-essentials': 'best-horror-games',
  'hidden-gems-since-2024': 'hidden-indie-gems',
  'best-multiplayer-experiences': 'best-co-op-games',
  'best-deckbuilders-turn-based': 'best-roguelikes-roguelites',
  'critically-acclaimed-2024': 'critics-and-players-2026',
});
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
    genre('rpg') && tag('singleplayer', 'single player') && !genre('simulation') && !any('hack and slash', 'roguelike', 'roguelite')
      && any('crpg', 'jrpg', 'action rpg', 'character customization', 'party based rpg', 'turn based combat')
      && !any('massively multiplayer', 'mmo', 'mmorpg', 'battle royale')],
  'best-co-op-games': [84, 500, 0, (_genre, tag, any) => tag('online co op', 'local co op', 'co op campaign')
    && !any('open world', 'sandbox', 'hack and slash', 'souls like', 'rhythm', 'massively multiplayer', 'mmo', 'mmorpg', 'pvp', 'moba', 'battle royale', 'sports', 'racing')],
  'best-horror-games': [80, 300, 0, (_genre, tag, any) => tag('survival horror', 'psychological horror', 'lovecraftian')
    && !any('rpg', 'shooter', 'open world', 'base building', 'crafting', 'strategy', 'simulation', 'puzzle platformer', 'platformer',
      'cozy', 'action rpg', 'relaxing', 'sandbox', 'massively multiplayer', 'visual novel', 'racing', 'sports', 'comedy')],
  'best-strategy-builder-games': [76, 20, 5, (genre, tag, any) =>
    genre('strategy', 'simulation') && tag(...strategy, 'automation', 'factory building', 'tower defense')
      && !any(...minigameStrategy)],
  'best-story-driven-adventures': [84, 300, 0, (genre, tag, any) =>
    (genre('adventure') || tag('visual novel', 'interactive fiction'))
      && any('story rich', 'choices matter', 'narrative', 'visual novel', 'interactive fiction')
      && !any('action', 'open world', 'shooter', 'strategy', 'platformer', 'simulation', 'roguelike', 'roguelite', 'hack and slash', 'metroidvania', 'souls like',
        'turn based', 'action rpg', 'survival', 'horror', 'fighting')],
  'best-indie-under-20-hours': [80, 20, 0, (_genre, tag, any, row) =>
    any('indie') && row.hltb_main > 0 && row.hltb_main <= 20 && tag('singleplayer', 'single player')],
  'best-competitive-multiplayer': [70, 1000, 0, (genre, tag, any) =>
    (tag('competitive', 'esports', 'battle royale', 'moba', 'arena shooter') || tag('pvp', 'online pvp') && genre('shooter', 'fighting', 'sports', 'racing'))
      && any(...multiplayer) && !any('survival', 'sandbox', 'roguelike', 'deckbuilder', 'open world')],
  'best-deckbuilders-turn-based': [76, 20, 5, (_genre, _tag, any) =>
    any('deckbuilder', 'deckbuilding', 'roguelike deckbuilder', 'card game', 'turn based combat', 'turn based tactics', 'turn based strategy')],
  'hidden-gems-since-2024': [82, 20, 0, (_genre, _tag, _any, row) =>
    row.release_date >= '2024-01-01' && row.review_count < 1000],
  'sci-fi-epics': [84, 1000, 0, (_genre, _tag, any, row) =>
    !any('horror', 'puzzle', 'roguelike', 'platformer', 'comedy', 'survival', 'base building') && any('sci fi', 'science fiction', 'cyberpunk', 'space opera') && any('adventure', 'rpg', 'story rich', 'open world')
    && (row.hltb_main >= 10 || any('open world', 'space opera') || any('story rich') && any('shooter', 'cyberpunk', 'space'))],
  'best-platformers': [84, 300, 0, (genre, tag, any) =>
    (genre('platformer') || tag('2d platformer', '3d platformer', 'precision platformer', 'puzzle platformer', 'collectathon'))
      && !any('rpg', 'sandbox', 'survival', 'horror', 'stealth', 'simulation', 'strategy', 'shooter', 'massively multiplayer', 'fighting', 'open world')],
  'best-roguelikes-roguelites': [78, 50, 0, (_genre, _tag, any) =>
    any('roguelike', 'roguelite', 'rogue like', 'rogue lite', 'roguevania', 'roguelike deckbuilder', 'action roguelike')
      && !any('sports', 'racing', 'simulation')],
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
    && !genre('rpg') && !any(...minigameStrategy)],
  'top-open-world-adventures': [84, 1000, 0, (genre, tag) =>
    tag('open world') && genre('adventure', 'action', 'rpg')
      && !genre('sports', 'racing', 'strategy', 'platformer', 'simulation', 'puzzle', 'massively multiplayer') && !tag('2d', 'base building', 'early access', 'text based')],
  'essential-metroidvanias': [78, 50, 0, (_genre, tag, any) =>
    tag('metroidvania') && any('platformer', '2d platformer', 'action adventure', 'exploration', 'nonlinear', 'non linear')],
  'hidden-indie-gems': [84, 20, 0, (_genre, _tag, any, row) => any('indie') && row.review_count < 500],
  'cozy-games-to-unwind': [76, 50, 0, (_genre, tag, any) =>
    tag('cozy', 'relaxing', 'wholesome', 'farming sim', 'life sim') && !any('horror', 'survival horror', 'pvp', 'visual novel', 'sexual content',
      'shooter', 'action', 'idle', 'clicker', 'strategy', 'drama')],
  'best-action-rpgs': [84, 1000, 0, (genre, tag, any) => genre('rpg') && genre('action')
    && (tag('action rpg', 'souls like', 'soulslike', 'real time combat', 'hack and slash'))
    && !any('turn based', 'turn based combat', 'turn based strategy', 'massively multiplayer', 'mmorpg', 'simulation', 'platformer', 'strategy')],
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
  if (slug === 'best-indie-under-20-hours') {
    const rank = row => isEditorialCore(slug, row.slug) ? indieOrder.indexOf(row.slug) : indieOrder.length;
    const difference = rank(a) - rank(b);
    if (difference) return difference;
  }
  // Same weighting as the Top Rated chart: a small sample stays near average
  // until enough people have rated the game, so a 97 from 400 reviews cannot
  // outrank a 95 from half a million. Hidden gems reward small samples instead.
  const hidden = slug === 'hidden-indie-gems';
  const score = row => {
    const prior = hidden ? 200 : row.steam_app_id ? 20_000 : 2_000;
    const count = row.review_count ?? 0;
    return ((row.score ?? 0) * count + 75 * prior) / (count + prior);
  };
  const players = (b.current_players ?? 0) - (a.current_players ?? 0);
  const reviews = (b.review_count ?? 0) - (a.review_count ?? 0);
  const quality = score(b) - score(a);
  const stable = () => a.id.localeCompare(b.id);
  if (/^most-wanted-\d{4}$/.test(slug)) return (anticipation.get(b.rawg_id)?.interest ?? 0) - (anticipation.get(a.rawg_id)?.interest ?? 0)
      || releaseDay(a.release_date).localeCompare(releaseDay(b.release_date)) || stable();
  if (slug === 'puzzle-adventures')
    return Number(puzzlePicks.has(b.slug)) - Number(puzzlePicks.has(a.slug)) || quality || stable();
  // The editors' core leads. New games that fit the rule fill the other places.
  const core = Number(isEditorialCore(slug, b.slug)) - Number(isEditorialCore(slug, a.slug));
  // Live activity decides between competitive games. A missing Steam count
  // falls back to audience size, so a busy game never drops to the bottom.
  const activity = row => Math.max(row.current_players ?? 0, (row.review_count ?? 0) / 40);
  if (slug === 'best-competitive-multiplayer') return core || activity(b) - activity(a) || quality || stable();
  if (hidden) return quality || -reviews || stable();
  return core || quality || reviews || players || stable();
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
  if (released.has(status)) tags.delete('early access');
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

  const core = isEditorialCore(slug, row.slug);
  // The page hides repackaged editions, so never spend a place on one.
  if (!core && /\b(?:game of the year|goty|definitive|enhanced|complete|ultimate|deluxe|gold|director['’]?s cut)\b(?:\s+edition)?\s*$/i.test(row.title)) return 'packaging edition';
  const launch = verifiedLaunches.get(row.steam_app_id);
  const verifiedLegacyLaunch = !status && launch && launch.title === normalize(row.title)
    && launch.date <= today && (launch.date === date || launch.catalogueDate === date);
  if (date > today || unreleased.has(status) || status === 'early access'
    || (!released.has(status) && (row.is_provisional || row.verdict_label === 'COMING SOON'
      || (any('early access') && !verifiedLegacyLaunch && !core)))) return 'full release required';
  const [minimum, reviews, years, matches] = rule;
  const score = core ? Math.min(minimum, 72) : minimum;
  if (years && !core && date < String(Number(today.slice(0, 4)) - years) + today.slice(4)) return 'outside the editorial release window';
  if ((row.score ?? 0) < score || (row.review_count ?? 0) < reviews
    || ((row.confidence ?? 0) < 0.2 && !((row.critic_source_count ?? 0) > 0 && (row.critic_score ?? 0) >= 80))) return 'insufficient review evidence';
  if (core) return null;
  return matches(genre, tag, any, { ...row, release_date: date }) ? null : 'insufficient genre, mode or playtime evidence';
}

export function withVerifiedEditorialModes(tags, modes) {
  const labels = { 'single player': 'Singleplayer', multiplayer: 'Multiplayer', 'co operative': 'Co-op', cooperative: 'Co-op' };
  return [...new Set([...tags, ...(modes ?? []).map(mode => Object.hasOwn(labels, normalize(mode.name)) ? labels[normalize(mode.name)] : null).filter(Boolean)])];
}
