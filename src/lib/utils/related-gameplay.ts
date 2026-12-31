import { normalizeTitle } from './slugify';
import { aWayOutDeveloper } from './reviewed-game-metadata.mjs';

export function relatedDeveloperFor(row: { id: string; slug: string; steam_app_id?: number | null; developer: string }) {
  if (row.id === aWayOutDeveloper.id && row.slug === 'a-way-out' && row.steam_app_id === aWayOutDeveloper.app &&
      ['Electronic Arts', aWayOutDeveloper.name].includes(row.developer)) return aWayOutDeveloper.catalogueName;
  return row.developer;
}

const GAMEPLAY_TAGS = new Set([
  'basebuilding', 'citybuilder', 'choicesmatter', 'colonysim', 'crafting', 'deckbuilding',
  'dungeoncrawler', 'farmingsim', 'management', 'metroidvania', 'rhythm',
  'roguelike', 'roguelite', 'soulslike', 'stealth', 'survival', 'tacticalrpg', 'towerdefense',
  'turnbasedcombat', 'visualnovel', 'openworld', 'sandbox', 'thirdperson',
  'fps', 'teambased', 'competitive', 'offroad', 'racing', 'driving', 'heroshooter', 'hackandslash', '2d', 'thirdpersonshooter',
]);

export function isRelatedGameplayTag(tag: string) {
  return GAMEPLAY_TAGS.has(normalizeTitle(tag));
}

export function sharedRelatedGameplay(left: string[], right: string[]) {
  const keys = new Set(right.map(normalizeTitle));
  return left.filter(tag => isRelatedGameplayTag(tag) && keys.has(normalizeTitle(tag)));
}
