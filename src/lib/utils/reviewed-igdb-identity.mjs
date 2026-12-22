import { computeConfidence, computeCriticScore, computeVerdictScore, normalizedScore } from './scoring.ts';

// Each entry binds the saved UUID and provider identity to independently reviewed
// contamination. Media replacements are the exact Steam listing's assets.
const reviewed = [
  // Steam 638230 and Wikidata Q677274 identify Journey. IGDB 15467 and
  // the saved gallery are shared with Strange Journey (Q840253).
  {
    slug: 'journey', id: 'b2da267c-6372-40a8-a11a-252bbeefdfbe',
    steam: 638230, rawg: 3254, igdb: 15467, incorrectCritic: 90, requirePair: true,
    cover: 'co26fw', gallery: ['mq7moenvlgnqyclhdsw0', 'scpuoq', 'scpuoy', 'scpuoo', 'scpuop', 'scpuor'],
    screenshot: 'ss_c7741b2d22bdd5e5765816c9ef1b1e675616ce81.1920x1080.jpg',
    descriptionPrefix: "Create your Sim's unique Star Wars story",
    description: 'Cross a desert of shifting sand and explore the ruins of a lost civilization on the way to a distant mountain, alone or with another traveler.',
  },
  // The Steam pixel remaster is not Final Fantasy X (Q223381, IGDB 418).
  // Do not substitute the original 1987 game's numeric identifier.
  {
    slug: 'final-fantasy', id: '4e7dc8e3-a69e-45b6-af26-b6bc4e733667',
    steam: 1173770, rawg: 1571, igdb: 418, incorrectCritic: 95, requirePair: true,
    cover: 'co1tr1', gallery: ['sc9ge7', 'sc9ge8', 'sc9ge9', 'sc9gea', 'sc9geb', 'sc9gec'],
    screenshot: 'ss_7e34ab09960bc0f761461c06433386e68c0a0174.1920x1080.jpg',
    descriptionPrefix: 'Final Fantasy X is the tenth main installment',
    description: 'Choose classes for four Warriors of Light and guide them on a quest to restore the power of the crystals in this pixel remaster of the first Final Fantasy.',
    oldReleaseDate: '2002-10-05', newReleaseDate: '2021-07-28',
  },
  // Steam 364360 (Q20712541) versus 594570 (Q29061507). Do not infer
  // a replacement critic input from the sequel or replace unverified art.
  {
    slug: 'total-war-warhammer', id: 'd8fab0b2-4e0b-4485-8bcf-12aa03af8f59',
    steam: 364360, rawg: 9845, igdb: 28028, incorrectCritic: 88, requirePair: true,
    gallery: [], descriptionPrefix: 'Total War: Warhammer II is a strategy game',
    description: 'Lead a faction across the Old World, managing provinces and alliances between real-time battles fought by armies of soldiers, monsters and spellcasters.',
  },
  {
    slug: 'here-be-dragons', id: '04356713-ddaa-43d7-894f-cb09a0f65c00',
    steam: 945680, rawg: 244820, igdb: 11667, incorrectCritic: 84,
    cover: 'co1x9d', gallery: ['nayznw6sfymbpnozvbbc', 'ijz5upwt8byoeqqz9oe6', 'laudrwpbnewynrwfvecp',
      'of67jvtvsqjukv1kwopq', 'zxsy44lw4v6ql2fvsaa6', 'rzu1cur1o808vmqt3epz'],
    screenshot: 'ss_e9f5b13f5dd7583eef69e2a6734774f3716e762a.1920x1080.jpg',
    descriptionPrefix: 'Dragon Quest XI continues the gameplay',
    description: 'Command a fleet in a satirical turn-based strategy game where unusual captains and sea monsters populate an illustrated map.',
    // Red Zero Games announced 1.0 on Jan 30, 2020 for Steam app 945680.
    oldReleaseDate: '2017-07-29', newReleaseDate: '2020-01-30',
  },
  {
    slug: 'the-park', id: '990f7c7b-9169-4d34-b146-2655e175125d',
    steam: 402020, rawg: 2487, igdb: 1262, incorrectCritic: 74,
    cover: 'co1v8x', gallery: ['vevt14vztlsidoewcrip', 'ijrnmongvn7vplw10bik', 'oyb4wcxtuc5egvqyw7u9',
      'bvpwrzlwglbajs3dxzpk', 'bjwrnizsisnykyj2unls'],
    screenshot: 'ss_66f008375f7734ef786c00e658f937ac4307862e.1920x1080.jpg',
  },
  {
    slug: 'out-of-line', id: '780e0a40-ba27-45ce-9836-70d3a5962689',
    steam: 1419290, rawg: 615092, igdb: 136636,
    cover: 'co2exu', gallery: ['sc8hgt', 'sc8hgu', 'sc8hgv', 'sc8hgw', 'sc8hgx', 'sc8hgy'],
    screenshot: 'ss_34e2e56fc6a2399d7ac9ec491e6e7924e0c03834.1920x1080.jpg',
    descriptionPrefix: 'A vibrant world of colorful shapes awaits!',
    description: 'Guide San through a hand-drawn puzzle adventure as he tries to escape the factory he once called home.',
  },
  {
    slug: 'under-the-island', id: '284ae49b-a265-4a21-ba85-d5733acf977b',
    steam: 1583520, rawg: 1015880, igdb: 231508,
    gallery: ['sckp1x', 'sckp1y', 'sckp1z'],
    screenshot: '342e99427d01270ab721447a5dd0d05cd6f72566/ss_342e99427d01270ab721447a5dd0d05cd6f72566.1920x1080.jpg',
    descriptionPrefix: 'Desert Island 64 (also known as Super Real Island)',
    description: 'Help Nia and Avocado save Seashell Island in a 2D action RPG with exploration, puzzles and encounters with monsters.',
  },
];

/** @param {number | null | undefined} steamAppId @param {number | null | undefined} igdbId @param {number | null} [rawgId] */
export function isReviewedIgdbMismatch(steamAppId, igdbId, rawgId = null) {
  return reviewed.some(record => record.igdb === igdbId && (record.steam === steamAppId || record.rawg === rawgId));
}

function igdbImageId(value) {
  return typeof value === 'string' ? value.match(/^https:\/\/images\.igdb\.com\/igdb\/image\/upload\/t_[a-z0-9_]+\/([a-z0-9]+)\.(?:jpg|png|webp)$/i)?.[1] : undefined;
}

// These identities can enter a chart even when the persisted score falls below its cutoff.
export const correctedScoreIds = reviewed.filter(game => game.incorrectCritic != null).map(game => game.id);

function correctRating(row) {
  const steamCount = row.steam_total_count;
  const steamCommunity = row.score_source === 'steam' && Number.isSafeInteger(steamCount) &&
    steamCount > 0 && row.review_count === steamCount ? normalizedScore(row.community_score) : null;
  const { score: critic, sourceCount } = computeCriticScore(null, row.rawg_metacritic);
  const confidence = computeConfidence(steamCount ?? 0, sourceCount, steamCommunity == null ? 'none' : 'steam');
  const score = computeVerdictScore(steamCommunity, critic, confidence);
  return { critic_score: critic, critic_source_count: sourceCount, confidence, score, verdict_score: score };
}

export function reviewedIgdbMetadata(row) {
  const item = reviewed.find(record => row.id === record.id && row.slug === record.slug);
  if (item?.requirePair && (row.steam_app_id !== item.steam || row.igdb_id !== item.igdb ||
      row.rawg_id !== item.rawg)) return {};
  if (!item || (row.igdb_id != null && row.igdb_id !== item.igdb) ||
    (row.steam_app_id != null && row.steam_app_id !== item.steam) ||
    (row.rawg_id != null && row.rawg_id !== item.rawg)) return {};

  const result = {};
  if (row.igdb_id === item.igdb) Object.assign(result, { igdb_id: null, igdb_url: null, igdb_rating: null, igdb_summary: null });
  if (item.incorrectCritic != null && row.critic_score === item.incorrectCritic) Object.assign(result, correctRating(row));
  if (item.oldReleaseDate && row.release_date === item.oldReleaseDate) result.reviewed_identity_release_date = item.newReleaseDate;
  if (row.is_featured_manual) return result;

  const art = `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${item.steam}/`;
  const screenshot = art + item.screenshot;
  if (item.cover && igdbImageId(row.cover_image) === item.cover) result.cover_image = art + 'library_600x900.jpg';
  if (item.gallery.includes(igdbImageId(row.header_image))) result.header_image = screenshot;
  if (Array.isArray(row.screenshots)) {
    const kept = row.screenshots.filter(image => !item.gallery.includes(igdbImageId(image)));
    if (kept.length !== row.screenshots.length) result.screenshots = kept.length ? kept : [screenshot];
  }
  if (item.descriptionPrefix && row.description?.startsWith(item.descriptionPrefix)) result.description = item.description;
  return result;
}
