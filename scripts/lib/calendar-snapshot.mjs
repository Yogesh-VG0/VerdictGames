import { igdbEssentialRecord } from '../../src/lib/external/igdb-record.mjs';
import { isPublicContentAllowed } from '../../src/lib/utils/public-safety.mjs';
import { calendarFeedKey, calendarCapacity, activeCalendarRows, validCalendarRow } from '../../src/lib/external/calendar-snapshot.mjs';

function eventsForGame(game, seen) {
  const record = igdbEssentialRecord(game, new Date(seen));
  if (!record || game.game_type !== 0 || !record.cover_image ||
      !isPublicContentAllowed({ ...record, description: [game.summary, game.storyline].join(' ') }) ||
      record.tags.some(tag => /^(?:erotic|sexual content|nudity)$/i.test(tag)) ||
      /cancel|delist|rumou?r|unconfirmed|offline|withdraw|delay/i.test(game.game_status?.status ?? '')) return [];
  const links = (game.external_games ?? []).filter(entry => entry.external_game_source?.name === 'Steam');
  if (links.length > 1 || links.length && String(record.steam_app_id) !== links[0].uid) return [];
  const shot = game.screenshots?.find(item => item.width >= 640 && item.height >= 360 &&
    item.width / item.height >= 1.65 && item.width / item.height <= 1.9);
  const entries = new Map();
  for (const release of game.release_dates ?? []) {
    if (release.date_format?.format !== 'YYYYMMDD' || !Number.isSafeInteger(release.date) ||
        release.date < 1 || release.date > 4102444800 ||
        release.release_region?.region?.toLowerCase() !== 'worldwide') continue;
    const kind = release.status?.name === 'Early Access' ? 'early' : release.status?.name === 'Full Release' ? 'full' : null;
    const date = new Date(release.date * 1000).toISOString().slice(0, 10);
    const key = date + '/' + kind;
    const item = { igdb: record.igdb_id, slug: record.slug, title: record.title, steam: record.steam_app_id,
      date, kind, platforms: [release.platform?.name], cover: game.cover.image_id, shot: shot?.image_id ?? null, seen };
    if (!validCalendarRow(item)) continue;
    if (entries.has(key)) item.platforms = [...new Set([...entries.get(key).platforms, ...item.platforms])];
    entries.set(key, item);
  }
  // Conflicting days for the same platform and milestone are not two launches.
  const rows = [...entries.values()];
  return rows.filter(row => !rows.some(other => row !== other && row.kind === other.kind &&
    other.platforms.some(platform => row.platforms.includes(platform))));
}

export function calendarCandidates(previous, games, now) {
  if (!Array.isArray(games) || !games.length || games.length > 40 ||
      new Set(games.map(game => game.id)).size !== games.length) throw Error('Invalid calendar cohort');
  const observed = new Set(games.map(game => game.id));
  const prior = previous ? activeCalendarRows(previous, now).filter(row => !observed.has(row.igdb)) : [];
  const fresh = games.flatMap(game => eventsForGame(game, now));
  const rows = [...activeCalendarRows({version: 1, events: fresh}, now), ...prior];
  return rows.filter(row => !rows.some(other => row.igdb !== other.igdb &&
    (row.slug === other.slug || row.title === other.title || row.steam && row.steam === other.steam)));
}

// The 14:53 slot has no scheduled IGDB storefront sweep. After the
// primary receipt, use spare capacity for a dated Calendar-only sample.
// Rotate near-term windows so the first page does not monopolize the feed.
export async function readCalendarWindow(slot, now, capacity, query, env = process.env) {
  const at = Date.parse(slot);
  if (env.VERDICT_CALENDAR_EVENTS !== 'igdb-v1' || env.AUTOMATIC_SLOT !== slot ||
      !Number.isSafeInteger(now) || !Number.isFinite(at) || now < at || now - at >= 600000 ||
      new Date(at).toISOString().slice(11) !== '14:53:00.000Z' ||
      !capacity('https://api.igdb.com', 2)) return;
  const day = Math.floor(at / 86400000);
  const start = (day + (day % 3) * 7) * 86400;
  const end = start + 7 * 86400;
  const games = await query('games', 'fields id,name,slug,summary,storyline,game_type,game_status.status,' +
    'cover.image_id,first_release_date,themes.name,genres.name,websites.url,' +
    'external_games.uid,external_games.external_game_source.name,' +
    'release_dates.date,release_dates.date_format.format,release_dates.status.name,' +
    'release_dates.platform.name,release_dates.release_region.region; ' +
    'where game_type = 0 & cover != null & release_dates != null & first_release_date >= ' +
    start + ' & first_release_date < ' + end + '; sort hypes desc; limit 40;');
  if (!Array.isArray(games) || games.length > 40 || games.some(game =>
    !Number.isSafeInteger(game?.first_release_date) || game.first_release_date < start ||
    game.first_release_date >= end)) throw Error('Invalid Calendar window response');
  return { games, observed: now };
}

// Call only after a successful scheduled feed receipt, outside all admission
// transactions. Recheck retained identities as well as the new cohort.
export async function publishCalendarSnapshot(sql, games, observed, slot, env = process.env) {
  if (env.VERDICT_CALENDAR_EVENTS !== 'igdb-v1' || !slot || env.AUTOMATIC_SLOT !== slot ||
      !Number.isSafeInteger(observed) || observed > Date.now() || Date.now() - observed > 600000) return;
  return sql.begin(async tx => {
    await tx`SET LOCAL lock_timeout='100ms'`;
    await tx`SET LOCAL statement_timeout='1200ms'`;
    await tx`SET LOCAL transaction_timeout='4500ms'`;
    const [stored] = await tx`SELECT payload FROM public.gx_cache WHERE feed_key=${calendarFeedKey} FOR UPDATE`;
    const candidates = calendarCandidates(stored?.payload, games, observed);
    const igdb = candidates.map(row => row.igdb);
    const apps = candidates.map(row => row.steam).filter(Boolean);
    const slugs = candidates.map(row => row.slug);
    const owners = await tx`
      SELECT 'igdb' AS provider,igdb_id::text AS identity FROM public.games WHERE igdb_id=ANY(${igdb}::integer[])
      UNION SELECT 'steam',steam_app_id::text FROM public.games WHERE steam_app_id=ANY(${apps}::bigint[])
      UNION SELECT source_name,source_game_id FROM public.game_sources
      WHERE (source_name='igdb' AND source_game_id=ANY(${igdb.map(String)}::text[]))
        OR (source_name='steam' AND source_game_id=ANY(${apps.map(String)}::text[]))
      UNION SELECT 'slug',slug FROM public.games WHERE slug=ANY(${slugs}::text[])
      UNION SELECT 'slug',slug FROM catalogue_mutation.slug_owner WHERE slug=ANY(${slugs}::text[])`;
    const reserved = new Set(owners.map(row => row.provider + ':' + row.identity));
    const available = candidates.filter(row => !reserved.has('slug:' + row.slug) &&
      !reserved.has('steam:' + row.steam) && !reserved.has('igdb:' + row.igdb));
    const events = available.slice(0, calendarCapacity);
    const payload = { version: 1, events, capped: available.length > events.length };
    if (Buffer.byteLength(JSON.stringify(payload)) > 96 * 1024) throw Error('Calendar snapshot too large');
    const [receipt] = await tx`INSERT INTO public.gx_cache(feed_key,payload,fetched_at,updated_at)
      VALUES (${calendarFeedKey},${tx.json(payload)},to_timestamp(${observed}::double precision / 1000),now())
      ON CONFLICT(feed_key) DO UPDATE SET payload=excluded.payload, fetched_at=excluded.fetched_at, updated_at=excluded.updated_at
      WHERE public.gx_cache.fetched_at < excluded.fetched_at
      RETURNING jsonb_array_length(payload->'events') AS rows`;
    if (receipt?.rows !== events.length) throw Error('Calendar snapshot publication deferred');
    return { rows: events.length, capped: payload.capped };
  });
}

// A successful upcoming job may defer the optional event snapshot. Read the
// stored feed independently, under the same freshness window as the web reader.
export function calendarHealth(row, now) {
  const fetched = Date.parse(row?.fetched_at ?? '');
  const snapshot = row?.payload;
  if (!Number.isSafeInteger(now) || !(fetched <= now && now - fetched <= 36 * 3600000) ||
      typeof snapshot?.capped !== 'boolean') throw Error('Missing or expired Calendar feed');
  const active = activeCalendarRows(snapshot,now);
  if (snapshot.events.some(event=>event.seen>fetched)) throw Error('Future Calendar observation');
  return {ageMinutes:Math.floor((now-fetched)/60000), active:active.length,
    observed:active.filter(event=>event.seen===fetched).length, capped:snapshot.capped};
}

export async function readCalendarHealth(sql) {
  const [row] = await sql.begin('read only',async tx=>{
    await tx`SET LOCAL lock_timeout='100ms'`;
    await tx`SET LOCAL statement_timeout='1200ms'`;
    return tx`SELECT fetched_at::text, payload FROM public.gx_cache
      WHERE feed_key=${calendarFeedKey} AND pg_column_size(payload) <= 262144`;
  });
  return calendarHealth(row,Date.now());
}
