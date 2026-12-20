import assert from 'node:assert/strict';
import { resolve, dirname } from 'node:path';
import { migrationDigest as hash } from './reconcile-current-data.mjs';
import { prepareApplicationShell, preparePublicShell } from './prepare-public-shell.mjs';
import { cataloguePaths } from '../edge/public-shell.mjs';
import { renderedAssets } from './prepare-rendered-service.mjs';
import { isUpcomingSnapshot } from '../../../src/lib/external/rawg-snapshot.mjs';
// Detached preparation only. No credentials, writable source or network
// fallback is passed into either application instance.
export async function renderPair(
  { modules, buildId, draft, release, candidate, saved, gxSnapshot, ranks, ref, windows },
  { Miniflare, convertV4MiniflareOptions },
) {
  assert.equal(hash(modules), buildId);
  assert.equal(hash(draft), candidate.source.projectionSha256);
  assert.equal(hash(candidate.plan.manifest), release.generation);
  assert.match(ref, /^[a-z]{20}$/);
  const releases = {
    successor: release,
    recovery: { ...release, generation: candidate.servingRollback.release.generation },
  };
  assert.equal(hash(candidate.servingRollback.manifest), releases.recovery.generation);
  const options = { compatibilityDate: '2026-11-17', compatibilityFlags: ['nodejs_compat'] };
  const db = 'https://' + ref + '.supabase.co',
    key = 'sb_publishable_offlineOnly01234567890123456789012345';
  const gxFetchedAt = gxSnapshot.fetched_at,
    fetchedMonth = gxFetchedAt.slice(0, 7);
  let gxMonth = fetchedMonth, selected = gxSnapshot.payload;
  assert(
    gxSnapshot.snapshot_version === 2 &&
      gxSnapshot.payload.length > 0 &&
      Date.parse(gxFetchedAt) <= Date.now(),
  );
  assert(
    isUpcomingSnapshot(saved.payload) &&
      saved.payload.complete &&
      saved.payload.results.length === saved.payload.count,
  );
  assert(Date.parse(saved.fetched_at) <= Date.now());
  assert(windows.length > 0 && windows.length <= 480);
  const games = new Map(draft.games.map((g) => [g.id, g])),
    scope = new Map(
      releases.successor.gameApi.filter(([, v]) => v.kind === 'related').map(([, v]) => [v.id, v.slug]),
    );
  assert.equal(games.size, 8340);
  assert.equal(scope.size, games.size);
  for (const [id, g] of games) assert.equal(scope.get(id), g.slug);
  assert.equal(new Set(ranks.map((r) => r[3])).size, 250);
  assert.equal(ranks.length, 250);
  const rows = ranks.map(([, k, rank, id], i) => {
    const g = games.get(id);
    assert(g && scope.get(id) === g.slug && rank === i + 1 && Number.isFinite(g.verdict_score));
    return { ...g, rank, ranking_score: g.verdict_score };
  });
  let gxReads = 0,
    gxFallbacks = 0;
  const omitted = new Set();
  const events = [];
  const outboundService = async (request) => {
    const u = new URL(request.url),
      rpc =
        u.origin === db &&
        u.pathname === '/rest/v1/rpc/explore_catalogue_page' &&
        request.method === 'POST' &&
        !u.search,
      trusted = rpc || (u.origin === db && /^\/rest\/v1\/[a-z0-9_]+$/.test(u.pathname));
    if (request.method === 'GET' && !request.headers.has('cookie')) {
      if (
        u.origin === db &&
        u.pathname === '/rest/v1/gx_cache' &&
        u.searchParams.get('feed_key') === 'eq.discovery:rawg:upcoming:v1'
      ) {
        return Response.json(request.headers.get('accept')?.includes('object') ? saved : [saved]);
      }
      if (u.origin === db && u.pathname === '/rest/v1/gx_calendar_month_snapshots') {
        assert.deepEqual([...u.searchParams.keys()].sort(), ['month_key', 'select']);
        assert.equal(u.searchParams.get('month_key'), 'eq.' + gxMonth);
        assert.equal(u.searchParams.get('select'), 'payload,fetched_at,snapshot_version');
        gxReads++;
        const page = { payload: selected, fetched_at: gxFetchedAt, snapshot_version: 2 };
        return Response.json(request.headers.get('accept')?.includes('object') ? page : [page]);
      }
      if (u.origin === db && u.pathname.includes('gx_')) return new Response(null, { status: 503 });
      if (
        u.href ===
        'https://proxy.gxcorner.games/new-content/corners/desktop/calendar/rnvh1hw83hx7oihefovrha1k/us/en?LANG=en&COUNTRY=US&LOCALE=en-US'
      ) {
        gxFallbacks++;
        return new Response(null, { status: 503 });
      }
    }
    if (
      request.method !== 'GET' &&
      u.origin === db &&
      u.pathname === '/rest/v1/gx_calendar_month_snapshots'
    ) {
      return new Response(null, { status: 503 });
    }
    const e = { op: request.method, path: trusted ? u.pathname : 'unknown', status: 503 };
    events.push(e);
    if (
      !trusted ||
      (!rpc && !['GET', 'HEAD'].includes(request.method)) ||
      events.length > 56 ||
      request.headers.has('cookie')
    )
      return new Response(null, { status: 503 });
    if (rpc) {
      const q = await request.json();
      assert(
        q.p_type === 'all-time' &&
          q.p_page === 1 &&
          q.p_page_size === 20 &&
          q.p_sort === 'default' &&
          !q.p_platform &&
          !q.p_genre,
      );
      e.status = 200;
      return Response.json({
        rows: rows.slice(0, 20),
        count: rows.length,
        fetchedAt: new Date().toISOString(),
      });
    }
    if (u.pathname !== '/rest/v1/games') {
      return new Response(null, { status: 503 });
    }
    try {
      const params = u.searchParams;
      const split = (s) => {
        let d = 0,
          quote = false,
          last = 0,
          parts = [];
        for (let i = 0; i < s.length; i++) {
          const c = s[i];
          if (c === '"' && s[i - 1] !== '\\') quote = !quote;
          if (quote) continue;
          if (c === '(' || c === '{') d++;
          if (c === ')' || c === '}') d--;
          if (!d && c === ',') {
            parts.push(s.slice(last, i));
            last = i + 1;
          }
        }
        assert(!quote && !d);
        parts.push(s.slice(last));
        return parts;
      };
      const list = (s) => {
        assert(s.startsWith('(') && s.endsWith(')'));
        return split(s.slice(1, -1));
      };
      const predicate = (s) => {
        if (/^(or|and)\(/.test(s)) {
          const predicates = list(s.slice(s.indexOf('('))).map(predicate);
          return (r) => (s.startsWith('or') ? predicates.some((f) => f(r)) : predicates.every((f) => f(r)));
        }
        const m = s.match(/^([a-z_]+)\.(not\.)?(is|eq|in|neq|gte|lte|gt|lt|cs)\.(.*)$/);
        if (!m) throw Error(s.slice(0, 80));
        const [, k, n, op, val] = m;
        if (!(k in draft.games[0])) throw Error('unknown column ' + k);
        const values =
          op === 'in' ? new Set(list(val).map((v) => (v.startsWith('"') ? JSON.parse(v) : v))) : null;
        return (r) => {
          let a = r[k];
          if (a == null && op !== 'is') return false;
          let b = typeof a === 'number' ? Number(val) : val;
          if (k === 'players_updated_at') {
            a = Date.parse(a);
            b = Date.parse(val);
            assert(Number.isFinite(a) && Number.isFinite(b));
          }
          const pass =
            op === 'is'
              ? String(a) === val
              : op === 'eq'
                ? String(a) === val
                : op === 'in'
                  ? values.has(String(a))
                  : op === 'neq'
                    ? String(a) !== val
                    : op === 'gte'
                      ? a >= b
                      : op === 'lte'
                        ? a <= b
                        : op === 'lt'
                          ? a < b
                          : op === 'gt'
                            ? a > b
                            : a.includes(val.slice(1, -1).replaceAll('"', ''));
          return n ? !pass : pass;
        };
      };
      const tests = [...params]
        .filter(([k]) => !['select', 'limit', 'order', 'offset'].includes(k))
        .map(([k, v]) => predicate(k + (k === 'or' ? '' : '.') + v));
      const order = (params.get('order') || '')
        .split(',')
        .filter(Boolean)
        .map((s) => s.split('.'));
      const found = draft.games.filter((g) => tests.every((f) => f(g)));
      found.sort((x, y) => {
        for (const [k, d, n] of order) {
          const a = x[k],
            b = y[k];
          if (a === b) continue;
          if (a == null || b == null)
            return (a == null ? 1 : -1) * (n === 'nullslast' || (!n && d !== 'desc') ? 1 : -1);
          return (a > b ? 1 : -1) * (d === 'desc' ? -1 : 1);
        }
        return 0;
      });
      const fields = params.get('select').split(','),
        offset = Number(params.get('offset') || 0),
        limit = Number(params.get('limit') || 1000);
      for (const field of fields)
        if (!(field in draft.games[0])) {
          assert(['igdb_summary', 'is_adult'].includes(field));
          omitted.add(field);
        }
      assert(
        (!request.headers.has('range') && found.length < 1000) ||
          (!request.headers.has('range') && params.has('limit')),
      );
      const data = found
        .slice(offset, offset + limit)
        .map((g) => Object.fromEntries(fields.map((k) => [k, g[k]])));

      e.status = 200;
      return Response.json(data, {
        headers: { 'content-range': offset + '-' + (offset + data.length - 1) + '/' + found.length },
      });
    } catch (err) {
      return new Response(null, { status: 503 });
    }
  };
  // Only the detached renderer receives the interval's calendar time.
  // Never alter host time, acquisition receipts, token checks or runtime Workers.
  const renderWorker = (issued) => {
    const entry = modules[0];
    const calendar = {
      type: 'ESModule',
      path: resolve(dirname(entry.path), 'period.mjs'),
      contents:
        'const Real=Date;globalThis.Date=class extends Real{constructor(...args){super(...(args.length?args:[' +
        issued +
        ']))}static now(){return ' +
        issued +
        '}};',
    };
    const prepared = [
      { ...entry, contents: 'import "./period.mjs";\n' + entry.contents },
      calendar,
      ...modules.slice(1),
    ];
    return new Miniflare(
      convertV4MiniflareOptions({
        workers: [
          {
            ...options,
            name: 'public-render',
            bindings: {
              SUPABASE_SERVICE_ROLE_KEY: 'local-offline-feed-only',
              NEXT_PUBLIC_SUPABASE_URL: db,
              NEXT_PUBLIC_SUPABASE_ANON_KEY: key,
              NEXT_PUBLIC_SITE_URL: 'https://www.verdict.games',
            },
            modules: prepared,
            outboundService,
          },
        ],
      }),
    );
  };
  let net = 0;
  const deny = () => {
    net++;
    return new Response(null, { status: 503 });
  };
  const renderer = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          ...options,
          name: 'offline',
          bindings: { VERDICT_CF_PREPARE: '1' },
          modules,
          outboundService: deny,
        },
      ],
    }),
  );
  let shell;
  try {
    shell = await prepareApplicationShell({
      build: buildId,
      issued: Date.now(),
      includeViews: true,
      render: async (path) => {
        const response = await renderer.dispatchFetch('https://www.verdict.games' + path, {
          headers: { accept: 'text/html', 'cf-connecting-ip': '203.0.113.1' },
        });
        return { response, upstreamRequests: net };
      },
    });
  } finally {
    await renderer.dispose();
  }
  assert.equal(net, 0);

  const sets = { successor: [], recovery: [] };
  const visible = new Map([...scope].map(([k, v]) => [v, k]));
  const revision = hash(draft);
  for (const [index, { issued, expires }] of windows.entries()) {
    assert(
      Number.isSafeInteger(issued) &&
        expires === issued + 300000 &&
        issued === windows[0].issued + index * 180000 &&
        issued % 180000 === 0,
    );
    assert(issued >= shell.manifest.issued && expires <= Math.min(release.expiresAt, shell.manifest.expires));
    assert(expires < Math.min(Date.parse(saved.fetched_at), Date.parse(gxFetchedAt)) + 43200000);
    // The paired shell selects the new window at midnight UTC. Both
    // months must come from the same response with its real fetch time.
    gxMonth = new Date(issued).toISOString().slice(0, 7);
    selected = gxMonth === fetchedMonth ? gxSnapshot.payload : gxSnapshot.next;
    assert(Array.isArray(selected) && selected.length > 0);
    assert(selected.every((game) => game.releaseDate.slice(0, 7) === gxMonth));
    if (new Date(expires).toISOString().slice(0, 7) !== gxMonth) {
      const nextMonth = new Date(expires).toISOString().slice(0, 7);
      assert(gxSnapshot.next?.length && gxSnapshot.next.every((g) => g.releaseDate.slice(0, 7) === nextMonth));
    }
    events.length = 0;
    gxReads = 0;
    gxFallbacks = 0;
    const htmls = new Map();
    const mf = renderWorker(issued);
    try {
      for (const path of cataloguePaths) {
        const response = await mf.dispatchFetch('https://www.verdict.games' + path, {
          headers: { accept: 'text/html', 'cf-connecting-ip': '192.0.2.77' },
        });
        const html = await response.text();
        assert(
          response.status === 200 &&
            !response.headers.has('set-cookie') &&
            !html.includes('local-offline-feed-only') &&
            !html.includes('sb_secret_'),
        );
        if (path === '/calendar') {
          const body = html.replaceAll(String.fromCharCode(92), '');
          assert.equal(gxReads, 1);
          assert.equal(gxFallbacks, 1);
          assert(
            body.includes('"gxSource":"snapshot","gxCount":') &&
              body.includes('"gxFetchedAt":"' + gxFetchedAt + '"'),
          );
          assert(body.includes('gx-cal:') && !body.includes('"unavailable":true'));
        }
        const links = Array.from(
          html
            .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
            .matchAll(/<a\b[^>]*?\shref="\/game\/([^"]+)"/gi),
          (m) => m[1],
        );
        assert(!html.includes('Some game collections are temporarily unavailable'));
        assert(links.every((x) => visible.has(x)));
        htmls.set(path, { html, headers: response.headers });
      }
    } finally {
      await mf.dispose();
    }
    assert(events.every((e) => e.status === 200));
    for (const [lane, release] of Object.entries(releases)) {
      const generation = release.generation;
      const catalogue = await preparePublicShell({
        generation,
        certificateExpires: release.expiresAt,
        issued,
        paths: cataloguePaths,
        render: async (path) => {
          const { html, headers } = htmls.get(path);
          return {
            response: new Response(html, { headers }),
            sourceGeneration: generation,
            validUntil: issued + 300000,
            complete: true,
          };
        },
      });
      const source = {
        generation,
        build: buildId,
        certificateExpires: release.expiresAt,
        revision,
        epoch: candidate.plan.manifest.epoch,
        count: games.size,
      };
      const ranking = {
        generation,
        revision: source.revision,
        epoch: source.epoch,
        slugs: rows.slice(0, 20).map((g) => g.slug),
      };
      renderedAssets({ application: shell, catalogue, source, visible, ranking, now: issued });

      sets[lane].push(catalogue);
    }
  }
  return { application: shell, ...sets };
}
