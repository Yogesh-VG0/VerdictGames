import { pathToFileURL } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';

// Each record has an independently matched Steam app. Never take IDs or URLs
// from the workflow caller. The summary contains no provider text or raw rows.
const expected = new Map([
  [113112, '1145360'],
  [14593, '367520'],
  [119133, '1245620'],
]);
// One candidate per review-count quantile from the closed catalogue with
// both IDs and a pre-Dec 2025 date. Recheck the Steam pair before use.
const stratified = new Map([
  [129798,'2660410'],[18969,'443650'],[115848,'2005090'],[55197,'602430'],
  [185776,'1771360'],[18357,'619390'],[6581,'251830'],[10329,'263740'],
  [505,'22450'],[345129,'716500'],[7661,'215160'],[1889,'61700'],
  [59573,'674520'],[204356,'1931730'],[24233,'98400'],[237573,'1805480'],
  [8214,'200900'],[21634,'252610'],[19,'12150'],[2130,'236090'],
  [19474,'1284410'],[117677,'1449690'],[339932,'206440'],[135243,'1426210'],
]);
const some = (rows, pred) => Array.isArray(rows) && rows.some(pred);
const positive = (n) => Number.isSafeInteger(n) && n > 0;
export async function observe(env, request = fetch, wait = pause) {
  const discovery = env.VG_DISCOVERY_SAMPLE === 'true';
  const sample = discovery ? stratified : expected;
  const ids = [...sample.keys()].join(',');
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
      const rows = await read(name === 'games' && result.checks.games ? 'upcoming' : name, 'https://api.igdb.com/v4/' + name, {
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
        '); limit ' + sample.size + ';',
      sample.size,
    );
    if (new Set(games.map((g) => g.id)).size !== games.length || games.some((g) => !sample.has(g.id)))
      throw Error('identity');
    const exact = games.filter((g) =>
      some(g.external_games, (e) => e.external_game_source?.name === 'Steam' && e.uid === sample.get(g.id)),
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
      'fields game_id,hastily,normally,completely,count,updated_at;' + predicate + ' limit ' + sample.size + ';',
      sample.size,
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
    let signalPredicate = predicate;
    const follows = new Map();
    const now = Math.floor(Date.now() / 1000);
    if (discovery) {
      const upcoming = await query('games',
        'fields first_release_date,hypes,game_type.type,game_status.status,external_games.uid,external_games.external_game_source.name;' +
        ' where first_release_date > ' + now + ' & first_release_date < ' + (now + 31536000) +
        ' & external_games != null; sort first_release_date asc; limit 100;', 100);
      const pairs = upcoming.flatMap(g => {
        const apps = new Set((g.external_games ?? []).filter(e => e.external_game_source?.name === 'Steam' &&
          /^[1-9][0-9]{0,9}$/.test(e.uid)).map(e => e.uid));
        return positive(g.id) && /^main game$/i.test(g.game_type?.type) && positive(g.first_release_date) &&
          g.first_release_date > now && g.first_release_date < now + 31536000 &&
          (g.game_status == null || /^(announced|unreleased|upcoming|in development|alpha|beta)$/i.test(g.game_status?.status)) && apps.size === 1 ? [{id:g.id, app:[...apps][0], hypes:g.hypes}] : [];
      });
      const future = pairs.filter(p => pairs.filter(q => q.id === p.id || q.app === p.app).length === 1).slice(0, 24);
      result.upcoming = { candidates:upcoming.length, uniqueSteam:future.length };
      allowed.clear();
      for (const game of future) {
        allowed.add(game.id);
        if (positive(game.hypes)) follows.set(game.id, game.hypes);
      }
      if (!allowed.size) throw Error('cohort');
      signalPredicate = ' where game_id = (' + [...allowed].join(',') + ') & popularity_type = (1,2,10);';
    }
    const signals = await query(
      'popularity_primitives',
      'fields game_id,popularity_type,value,calculated_at;' + signalPredicate + (discovery ? ' limit 72;' : ' limit 60;'),
      discovery ? 72 : 60,
    );
    if (signals.some((t) => !allowed.has(t.game_id))) throw Error('signals');
    result.signals = result.types.filter(type => !discovery || [1,2,10].includes(type)).map((type) => {
      const valid = signals.filter(
        (t) =>
          t.popularity_type === type &&
          Number.isFinite(t.value) &&
          t.value >= 0 &&
          positive(t.calculated_at) &&
          t.calculated_at <= now,
      );
      if (discovery && type === 10) {
        // Association with follows cannot establish units or a sorting convention.
        const pairs = valid.filter(t => t.value > 0 && now - t.calculated_at <= 172800 &&
          follows.has(t.game_id) && valid.filter(s => s.game_id === t.game_id).length === 1);
        let same = 0, opposite = 0;
        pairs.forEach((a,i) => {
          for (const b of pairs.slice(i+1)) {
            const sign = (a.value - b.value) * (follows.get(a.game_id) - follows.get(b.game_id));
            if (sign > 0) same++;
            if (sign < 0) opposite++;
          }
        });
        result.agreement = { paired: pairs.length, same, opposite };
      }
      const unique = (rows) => new Set(rows.map((t) => t.game_id)).size;
      return {
        type,
        observed: unique(valid),
        ...(discovery && { positive48h: unique(valid.filter(t => t.value > 0 && now - t.calculated_at <= 172800)) }),
        within48h: unique(valid.filter((t) => now - t.calculated_at <= 172800)),
      };
    });
    result.igdb = true;
  } catch {
    result.igdb = false;
  }
  if (discovery) return { ...result, elapsedMs:Date.now() - started };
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
  if (!result.igdb || (process.env.VG_DISCOVERY_SAMPLE !== 'true' && !result.rawg)) process.exitCode = 1;
}
