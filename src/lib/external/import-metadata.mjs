import { catalogueRelease } from './catalogue-observation.mjs';
import { exactSteamGame, roleEvidence, editionKey } from './catalogue-credits.mjs';
import { igdbEssentialRecord } from './igdb-record.mjs';
import { steamVerifiedFullRelease } from './steam-release-evidence.mjs';
import { reviewedGameMetadata } from '../utils/reviewed-game-metadata.mjs';
import { reviewedNintendoEdition, switchEditions } from '../utils/reviewed-nintendo-release.mjs';

const list = values => Array.isArray(values) ? values.filter(value => typeof value === 'string' && value.trim()) : [];
const distinct = values => [...new Set(list(values))];
export const importFields = ['developer','publisher','platforms','genres','release_date','release_status'];

export function metadataLocked(row) {
  return !!(row?.is_featured_manual || row?.is_trending_manual || row?.manual_score != null);
}

// These approved lifecycle decisions are no longer distinguishable from
// automatic observations by looking at the data alone.
const reviewedLifecycle = new Set([
  '0cc4b64d-b705-4e87-92e5-e8dd03ba8e9b', // 7-days-to-die
  '10ee93a8-cdef-42af-861d-eb832747a9c1', // against-the-storm
  'f81cc77c-b33d-419d-892d-aa450d6c0333', // battlerite
  'b79932dd-c091-48b8-8dd7-f35d817fed94', // beat-saber
  '6bd682d9-170e-4657-9888-7868e455de34', // brotato
  'f8a3d606-ae89-4d4c-81c1-a0a986713edb', // carx-drift-racing-online
  '7303cc6a-2096-4a39-a6d9-692472ceb9c3', // clone-drone-in-the-danger-zone
  '371f5f50-cc6a-4671-979c-0a50e7c132fd', // dave-the-diver
  '48d8801b-5a27-4be3-abe5-18242f8501ef', // dayz
  '2affa3f0-f8b9-4880-8ed7-f325bd8b0c16', // dead-cells
  '9d689387-60af-4fdb-a230-6838da9474f5', // deep-rock-galactic-survivor
  'd3454688-d9b9-489b-b8be-1894f155fbe2', // ender-lilies-quietus-of-the-knights
  'df3b3ea1-3d90-470f-8d40-9b6a231cffbf', // golf-with-your-friends
  '7f897f40-f479-47f0-9d56-a7da492cb632', // green-hell
  'c0c11934-d1e1-4db3-b1ee-72b8d7d07e6b', // gunfire-reborn
  '4e664f55-a210-440a-aead-f391f6008832', // hunt-showdown
  'e667ce6c-cb3c-44d3-b744-0ca9d6bff216', // kenshi
  '5de72f8e-bdbd-466f-af7c-4b67b71d0f4f', // last-epoch
  'ae07a960-39e8-4053-b38a-7c3a7a5b452b', // no-rest-for-the-wicked
  'a4522189-5cac-4903-90c3-f51b3152b78e', // northgard
  '8773d44f-9d58-4305-b49a-f8554b5d8dec', // oxygen-not-included
  '267525e0-fe5c-44bf-91c4-c43e4f65ac51', // palworld
  '298478cc-4a3e-4892-9ff6-aeeae15dbfd7', // path-of-exile-2
  '0cb2f186-caa0-492c-ae2d-1cd17980f92d', // pavlov-vr
  'b0bf7d98-315c-4ce7-b9b8-c9dcf5751ddf', // raft
  '8fbf1298-d436-45b8-8d36-25dfe12a6da9', // rimworld
  'b548d39b-30dc-4a50-b745-e90f1a3212d9', // sanabi
  '84b47c7c-6ef0-4afd-8e52-30f73259f080', // scum
  'dcc3da60-45e4-4f99-9e13-2ecb03e933e2', // skul-the-hero-slayer
  '4614d644-480a-4183-b3f4-406b8bcb164f', // slay-the-spire
  'de6c400a-8f20-4f7f-bf09-5f4ea192698a', // slime-rancher-2
  'f58da21b-0501-4d3e-b426-b1db45354a51', // space-engineers
  'd3ab2965-f637-4823-ad8a-5efd1e6e93ec', // stranded-deep
  '83b0965a-28fc-4fb3-8492-f0dcc5ba31b6', // subnautica-below-zero
  'd9816754-9aac-420c-b39b-d9a28205c3b6', // the-planet-crafter
  '09ecad5d-51dd-41e8-9459-1e5025ef874f', // v-rising
  '577ad50b-d5dd-414e-8745-3181c7a66bbe', // vampire-survivors
  '818894d7-d141-4eb4-a0aa-02f261b92442', // vampire-the-masquerade-bloodhunt
  'b99113f4-d769-42f7-97a1-f2266a8a0f6b', // wolcen-lords-of-mayhem
  'cbb91ccb-73bb-42d2-853b-c65ce80fd149', // wreckfest
]);
export function lifecycleLocked(row) {
  if (!row) return false;
  const reviewed = reviewedGameMetadata(row);
  return metadataLocked(row) || reviewedLifecycle.has(row.id) ||
    !!(reviewed.release_date || reviewed.release_status || reviewed.reviewed_identity_release_date);
}

// Inputs are existing importer responses. No network reads and no client
// dependency. The receipt contains field names and source classes, never
// provider payloads. It travels with the job rather than public game data.
export function importMetadata(existing, rawg, linkedApp, details, confirmed, rawPlatforms, now = new Date()) {
  const steam = exactSteamGame(rawg, linkedApp, details);
  const candidate = igdbEssentialRecord(confirmed,now);
  const matches = candidate && editionKey(candidate.title) === editionKey(rawg.name) &&
    (!existing?.igdb_id || candidate.igdb_id === existing.igdb_id) &&
    (!candidate.steam_app_id || !linkedApp || candidate.steam_app_id === linkedApp);
  const igdb = matches ? candidate : null;
  /** @type {{developer:string,publisher:string,platforms:string[],genres:string[]}} */
  const fields = {developer:"", publisher:"", platforms:[], genres:[]};
  const sources = {};
  const mismatches = new Set();
  const reviewed = existing ? reviewedGameMetadata(existing) : {};
  const locked = metadataLocked(existing);
  const hold = field => locked || Object.hasOwn(reviewed,field);
  if (confirmed && !matches) mismatches.add('igdb');
  if (details && !steam) mismatches.add('steam');
  for (const key of ['developer','publisher']) {
    const proposal = roleEvidence(rawg,steam,matches ? confirmed : null,key);
    const old = existing?.[key]?.trim();
    if (proposal.source === 'conflict' || (existing && !old && proposal.value) || (old && proposal.value &&
        editionKey(old) !== editionKey(proposal.value))) mismatches.add(key);
    // A legacy credit has no trustworthy automatic origin. Surface the
    // difference for a reviewed repair. Never erase it on partial evidence.
    const preserve = old || hold(key);
    fields[key] = preserve ? (existing?.[key] ?? '') : proposal.value;
    sources[key] = preserve ? 'stored' : proposal.source;
  }

  const hardware = [['windows','PC'],['mac','macOS'],['linux','Linux']]
    .filter(([os])=>steam?.platforms?.[os]===true).map(([,name])=>name);
  const edition = reviewedNintendoEdition(rawg);
  const evidence = [
    ['igdb',igdb?.platforms || []],['steam',hardware],
    ['rawg',switchEditions(list(rawPlatforms),matches ? confirmed : null)],
  ].filter(([,values])=>values.length);
  const observed = edition ? [edition.platform] : distinct(evidence.flatMap(([,values])=>values));
  const prior = list(existing?.platforms);
  if (prior.length && observed.some(platform=>!prior.includes(platform))) mismatches.add('platforms');
  fields.platforms = hold('platforms') ? prior : distinct([...prior,...observed]);
  sources.platforms = hold('platforms') ? 'stored' :
    [prior.length && 'stored',...(edition ? ['reviewed'] : evidence.map(([source])=>source))].filter(Boolean).join('+') || 'missing';

  const steamGenres = Array.isArray(steam?.genres) ? distinct(steam.genres.filter(g=>Number(g?.id)!==70)
    .map(g=>g?.description)).filter(name=>!/^early[ _-]access$/i.test(name)) : [];
  const fallbackGenres = Array.isArray(rawg.genres) ? distinct(rawg.genres.map(g=>g?.name)) : [];
  const preferred = igdb?.genres.length ? igdb.genres : steamGenres.length ? steamGenres : fallbackGenres;
  const oldGenres = list(existing?.genres);
  const genreConflict = igdb?.genres.length && steamGenres.length &&
    !steamGenres.some(name=>igdb.genres.some(g=>editionKey(name)===editionKey(g)));
  if (genreConflict || (oldGenres.length && preferred.length &&
      !preferred.some(name=>oldGenres.some(g=>editionKey(name)===editionKey(g))))) mismatches.add('genres');
  fields.genres = oldGenres.length || hold('genres') ? oldGenres : genreConflict ? [] : preferred;
  sources.genres = oldGenres.length || hold('genres') ? 'stored' : genreConflict ? 'conflict' :
    igdb?.genres.length ? 'igdb' : steamGenres.length ? 'steam' : fallbackGenres.length ? 'rawg' : 'missing';

  const release = catalogueRelease(existing,rawg,linkedApp,steam,matches ? confirmed : null,now);
  const store = steamVerifiedFullRelease(steam,{appId:linkedApp,now});
  // A later store launch can be a port. Never substitute it for the
  // original release. Estimates are not proof of a full release.
  if (!existing && igdb?.release_date && !release.fields.release_date)
    release.fields.release_date=igdb.release_date;
  if (!existing && igdb?.release_status==='upcoming' && !release.fields.release_status)
    release.fields.release_status='upcoming';
  if (!existing && !igdb?.release_date && !rawg.released && !rawg.tba && store.release_date)
    Object.assign(release.fields,store);
  for (const key of ['release_date','release_status']) {
    const proposed = release.fields[key];
    const old = existing?.[key];
    const disagreement = igdb?.[key] && store[key] && igdb[key]!==store[key] &&
      !(key==='release_date' && igdb[key] < store[key] && rawg.released===igdb[key]);
    const conflict = disagreement || (key==='release_date' && !igdb?.[key] && store[key] &&
      rawg.released && store[key]!==rawg.released);
    if (conflict || (old && igdb?.[key] && igdb[key]!==old)) mismatches.add(key);
    if (lifecycleLocked(existing) || conflict) {
      release.fields[key]=old ?? null;
      sources[key]=old ? 'stored' : 'conflict';
    } else sources[key]=!proposed ? (old ? 'stored' : 'missing') : proposed===old ? 'stored' :
      igdb?.[key]===proposed ? 'igdb' : store[key]===proposed ? 'steam' : 'rawg';
  }
  return { ...release, metadata:fields, receipt:{sources, mismatches:[...mismatches]} };
}
