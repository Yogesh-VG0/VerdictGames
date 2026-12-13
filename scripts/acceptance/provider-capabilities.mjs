import { pathToFileURL } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';

// Each record has an independently matched Steam app. Never take IDs or URLs
// from the workflow caller. The summary contains no provider text or raw rows.
const expected = new Map([
  [113112, '1145360'],
  [14593, '367520'],
  [119133, '1245620'],
]);
const ids = [...expected.keys()].join(',');
const some = (rows, pred) => Array.isArray(rows) && rows.some(pred);
const positive = (n) => Number.isSafeInteger(n) && n > 0;
export async function observe(env, request = fetch, wait = pause) {
  const result = { calls: 0, bytes: 0, checks: {} };
  const started = Date.now();
  const ageDays = (timestamp) => {
    const elapsed = Date.now() - timestamp;
    return Number.isFinite(elapsed) && elapsed >= 0 ? Math.floor(elapsed / 86400000) : null;
  };
  const ages = rows => rows.map(row => positive(row.updated_at) ? ageDays(row.updated_at * 1000) : null)
    .filter(age => age !== null).sort((a, b) => a - b);
  async function read(name, url, init = {}) {
    if (++result.calls > 6) throw Error('limit');
    const r = await request(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(7000) });
    result.checks[name] = { status: r.status };
    if (!r.ok) {
      await r.body?.cancel();
      throw Error('provider');
    }
    let total = 0;
    const chunks = [];
    for await (const chunk of r.body) {
      total += chunk.length;
      if (total > 512 * 1024) throw Error('size');
      chunks.push(chunk);
    }
    result.bytes += total;
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
  try {
    if (!env.TWITCH_CLIENT_ID || !env.TWITCH_CLIENT_SECRET) throw Error('credentials');
    const token = await read('oauth', 'https://id.twitch.tv/oauth2/token', {
      method: 'POST',
      body: new URLSearchParams({
        client_id: env.TWITCH_CLIENT_ID,
        client_secret: env.TWITCH_CLIENT_SECRET,
        grant_type: 'client_credentials',
      }),
    });
    if (typeof token.access_token !== 'string' || !token.access_token) throw Error('token');
    const query = async (name, body, limit) => {
      await wait(350);
      const rows = await read(name, 'https://api.igdb.com/v4/' + name, {
        method: 'POST',
        body,
        headers: {
          'Client-ID': env.TWITCH_CLIENT_ID,
          Authorization: 'Bearer ' + token.access_token,
          'Content-Type': 'text/plain',
        },
      });
      if (!Array.isArray(rows) || rows.length > limit) throw Error('contract');
      return rows;
    };
    const types = await query('popularity_types', 'fields name,updated_at; sort id asc; limit 20;', 20);
    const available = new Set(types.map((t) => t.id).filter(positive));
    result.types = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].filter((id) => available.has(id));
    const games = await query(
      'games',
      'fields updated_at,game_modes,platforms,release_dates.platform,release_dates.date,involved_companies.company,involved_companies.developer,involved_companies.publisher,cover,artworks,external_games.uid,external_games.external_game_source.name; where id = (' +
        ids +
        '); limit 3;',
      3,
    );
    if (new Set(games.map((g) => g.id)).size !== games.length || games.some((g) => !expected.has(g.id)))
      throw Error('identity');
    const exact = games.filter((g) =>
      some(g.external_games, (e) => e.external_game_source?.name === 'Steam' && e.uid === expected.get(g.id)),
    );
    result.exact = exact.length;
    result.metadataAgeDays = ages(exact);
    const count = (fn) => exact.filter(fn).length;
    result.coverage = {
      modes: count((g) => some(g.game_modes, positive)),
      platforms: count((g) => some(g.platforms, positive)),
      dated: count((g) =>
        some(g.release_dates, (r) => positive(r.date) && g.platforms?.includes(r.platform)),
      ),
      developers: count((g) =>
        some(g.involved_companies, (c) => c.developer === true && positive(c.company)),
      ),
      publishers: count((g) =>
        some(g.involved_companies, (c) => c.publisher === true && positive(c.company)),
      ),
      artwork: count((g) => some(g.artworks, positive)),
      cover: count((g) => positive(g.cover)),
      updated: count((g) => positive(g.updated_at)),
    };
    if (!exact.length) throw Error('identity');
    const allowed = new Set(exact.map((g) => g.id));
    const predicate = ' where game_id = (' + [...allowed].join(',') + ');';
    const times = await query(
      'game_time_to_beats',
      'fields game_id,hastily,normally,completely,count,updated_at;' + predicate + ' limit 3;',
      3,
    );
    if (
      times.some((t) => !allowed.has(t.game_id)) ||
      new Set(times.map((t) => t.game_id)).size !== times.length
    )
      throw Error('time');
    result.times = Object.fromEntries(
      ['hastily', 'normally', 'completely'].map((k) => [
        k,
        times.filter((t) => positive(t[k]) && positive(t.count)).length,
      ]),
    );
    result.timeAgeDays = ages(times);
    result.timeWithFiveSubmissions = times.filter(t => positive(t.hastily) && positive(t.count) && t.count >= 5).length;
    const signals = await query(
      'popularity_primitives',
      'fields game_id,popularity_type,value,calculated_at;' + predicate + ' limit 60;',
      60,
    );
    const now = Math.floor(Date.now() / 1000);
    if (signals.some((t) => !allowed.has(t.game_id))) throw Error('signals');
    result.signals = result.types.map((type) => {
      const valid = signals.filter(
        (t) =>
          t.popularity_type === type &&
          Number.isFinite(t.value) &&
          t.value >= 0 &&
          positive(t.calculated_at) &&
          t.calculated_at <= now,
      );
      const unique = (rows) => new Set(rows.map((t) => t.game_id)).size;
      return {
        type,
        observed: unique(valid),
        within48h: unique(valid.filter((t) => now - t.calculated_at <= 172800)),
      };
    });
    result.igdb = true;
  } catch {
    result.igdb = false;
  }
  try {
    if (!env.RAWG_API_KEY) throw Error('credentials');
    const r = await read(
      'detail',
      'https://api.rawg.io/api/games/274755?' + new URLSearchParams({ key: env.RAWG_API_KEY }),
    );
    if (r.id !== 274755 || r.slug !== 'hades-2018') throw Error('identity');
    result.fields = ['developers', 'publishers', 'genres', 'tags', 'platforms', 'stores'].filter(
      (k) => Array.isArray(r[k]) && r[k].length,
    );
    result.intent = positive(r.added_by_status?.toplay);
    result.rawgAgeDays = ageDays(Date.parse(r.updated));
    result.platformDates = some(
      r.platforms,
      (p) => positive(p.platform?.id) && /^\d{4}-\d\d-\d\d$/.test(p.released_at),
    );
    result.rawg = true;
  } catch {
    result.rawg = false;
  }
  result.elapsedMs = Date.now() - started;
  return result;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await observe(process.env);
  console.log(JSON.stringify(result));
  if (!result.igdb || !result.rawg) process.exitCode = 1;
}
