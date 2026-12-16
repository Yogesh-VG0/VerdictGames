import { visibilityPermitsServing } from "../database/withdrawal-ledger.mjs";
import { acceptsProof } from "./catalogue-proof.mjs";
import { readWindow, requestProjectionAcceptance, reserveCatalogueRead } from "./read-admission.mjs";
import { parseCompactLookup, readCompactLookup } from './compact-catalogue-lookup.mjs';
import { isDiscoveryBrowse, parseDiscoveryBrowse } from './discovery-browse.mjs';

const sorts = new Set(["relevance", "recently-added"]);
const extraSorts = new Set(["newest", "top-rated"]);
const keys = new Set(["q", "genre", "platform", "year", "monetization", "sort", "page", "developer", "publisher", "minScore", "fromYear", "toYear", "minReviews", "mode", "after"]);
const digest = /^[0-9a-f]{64}$/;
const headers = { "Cache-Control": "private, no-store", "Content-Type": "application/json; charset=utf-8",
  "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex, nofollow" };
const fail = status => new Response(null, { status, headers });
function leasedReply(body, release) {
  return new Response(body, { headers: { ...headers, 'X-Verdict-Catalogue-Generation': release.generation,
    'X-Verdict-Catalogue-Certificate': release.certificate, 'X-Verdict-Catalogue-Expires': String(release.expires_at) } });
}
async function publicationProjection(request, env, url) {
  const { CATALOGUE_PUBLICATION_PROOF: proof, CATALOGUE_SERVICE_ORIGIN: origin } = env;
  if (url.origin !== origin || request.headers.has('Origin') || proof === env.PROBE_KEY || !acceptsProof(request, proof)) return fail(404);
  const { searchParams: args } = url;
  if (request.method === 'HEAD') {
    if (args.size !== 0) return fail(400);
    const window = readWindow(Date.now());
    if (!window || !env.READ_ADMISSION || !env.CATALOGUE_BURST ||
        env.BROWSE_ROLLING !== '1' || env.CATALOGUE_INDEXED_LOOKUPS !== '1') return fail(503);
    try {
      const burst = await env.CATALOGUE_BURST.limit({ key: 'publication-precheck' });
      if (!burst.success) return fail(429);
      const capacity = await env.READ_ADMISSION.getByName('catalogue-r4-projection').canReserveAcceptance(window.start);
      return fail(capacity === true ? 204 : 503);
    } catch {
      return fail(503);
    }
  }
  if (request.method !== 'GET' && request.method !== 'POST') return fail(404);
  const candidate = args.get('candidate');
  const active = args.get('active');
  const successor = args.get('successor');
  const expectedCertificate = args.get('certificate');
  const slug = args.get('slug');
  const peer = args.get('peer');
  const ids = args.get('ids');
  const pair = peer !== null || ids !== null;
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  const expectedIds = ids?.split(',') ?? [];
  const reserve = request.method === 'POST';
  const minimum = args.get('minimum');
  if (args.size !== (pair ? 7 : 5) || new Set(args.keys()).size !== args.size ||
      ![candidate, active, successor].every(value => digest.test(value ?? '')) ||
      !/^[a-z0-9-]{1,100}$/.test(slug ?? '') ||
      (pair && (!/^[a-z0-9-]{1,100}$/.test(peer ?? '') || slug >= peer ||
        expectedIds.length !== 2 || !expectedIds.every(id => uuid.test(id)) || expectedIds[0] === expectedIds[1])) ||
      (reserve ? !['2', '3'].includes(minimum) : ![active, successor].includes(expectedCertificate))) return fail(400);
  if (!env.READ_ADMISSION || !env.CATALOGUE || !env.VISIBILITY || !env.CATALOGUE_BURST || !env.CATALOGUE_CLIENT_BURST ||
      env.BROWSE_ROLLING !== '1' || env.CATALOGUE_INDEXED_LOOKUPS !== '1') return fail(503);
  try {
    const [burst, caller] = await Promise.all([
      env.CATALOGUE_BURST.limit({ key: 'publication-projection' }),
      env.CATALOGUE_CLIENT_BURST.limit({ key: 'publication-' + (request.headers.get('CF-Connecting-IP') ?? 'unclassified') }),
    ]);
    if (!burst.success || !caller.success) return fail(429);
    const scopeInputs = pair ? [active, successor, slug, peer, ...expectedIds] : [active, successor, slug];
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(scopeInputs)));
    const scope = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
    const grant = await requestProjectionAcceptance(env.READ_ADMISSION, reserve ? 'reserve' : 'read', candidate, scope, Number(minimum));
    if (reserve && grant === 'daily-limit') {
      return new Response(null, { status: 429, headers: { ...headers, 'X-Verdict-Publication-Admission': 'daily-limit' } });
    }
    if (!grant) return fail(503);
    if (reserve) return fail(grant === true ? 204 : 503);
    const lookup = { kind: 'compare', g1: slug, g2: peer ?? slug, expectedCertificate };
    const result = await readCompactLookup(env, lookup, null, grant);
    if (pair && (result?.data.game1?.id !== expectedIds[0] || result?.data.game2?.id !== expectedIds[1])) return fail(503);
    return result ? leasedReply(JSON.stringify({ success: true, data: result.data }), result.release) : fail(503);
  } catch {
    return fail(503);
  }
}
const rollingQuery = `SELECT r.generation,r.certificate,r.expires_at,
  json_extract(r.modes,?) AS mode,p.body
  FROM browse_release r LEFT JOIN browse_release_page p ON p.generation=r.generation AND p.mode=? AND p.page=?
  WHERE r.slot=1 AND r.observed_at<=? AND r.expires_at>?`;

async function readRollingBrowse(env, sort, page, requested, grant) {
  const now = Date.now();
  const result = await env.CATALOGUE.prepare(rollingQuery).bind(`$.${sort}`, sort, page, now, now).all();
  if (!Number.isSafeInteger(result.meta?.rows_read) || result.meta.rows_read < 0 || result.meta.rows_read > grant.hold) {
    await grant.stub.close(grant.start);
    return fail(503);
  }
  const [row] = result.results;
  if (!result.success || !row?.mode || !digest.test(row.generation) || !digest.test(row.certificate) ||
      !Number.isSafeInteger(row.expires_at)) return fail(503);
  if (requested && row.generation !== requested) return fail(409);
  const { total, exact, qualified } = JSON.parse(row.mode);
  if (!Number.isSafeInteger(total) || total < 0 || typeof exact !== 'boolean' ||
      (extraSorts.has(sort) && qualified !== true)) return fail(503);
  const beyond = (page - 1) * 25 >= total;
  const body = beyond ? JSON.stringify({ success: true, data: { items: [], total, page, pageSize: 25, totalIsExact: exact, hasMore: false } }) : row.body;
  if (typeof body !== 'string' || !await visibilityPermitsServing(env.VISIBILITY, row.certificate, row.certificate) ||
      Date.now() >= Math.min(row.expires_at, grant.deadline)) return fail(503);
  return leasedReply(body, row);
}

// The certified snapshot supplies order and identity. The application hydrates
// the visible page from the authoritative source for scores and display fields.
const query = `WITH page AS MATERIALIZED (
    SELECT rank,card FROM browse_card WHERE sort=? AND rank>? ORDER BY rank LIMIT 25
  ), grouped AS (
    SELECT count(*) AS size,min(rank) AS first,max(rank) AS last,
      json_group_array(json_object('id',card->>'id','slug',card->>'slug') ORDER BY rank) AS items FROM page
  ) SELECT expires_at,json_object('success',json('true'),'data',json_object(
    'items',json(items),'total',total,'page',?,'pageSize',25,
    'totalIsExact',CASE WHEN exact THEN json('true') ELSE json('false') END,
    'hasMore',CASE WHEN last<total THEN json('true') ELSE json('false') END,
    'notice',CASE WHEN NOT exact THEN 'Results are from a bounded catalogue selection. Use filters to narrow the search.' END
  )) AS body FROM browse_snapshot CROSS JOIN grouped
  WHERE sort=? AND generation=? AND expires_at>? AND size=max(0,min(25,total-?))
    AND (size=0 OR first=? AND last=first+size-1)`;

const worker = {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/internal/publication-projection') return publicationProjection(request, env, url);
    const activity = url.pathname === '/api/internal/activity' && env.CATALOGUE_PLAYER_ACTIVITY === '1';
    const focusedLookup = activity || url.pathname === '/api/internal/compare';
    if (url.origin !== env.CATALOGUE_SERVICE_ORIGIN || !(url.pathname === '/api/internal/catalogue' || focusedLookup) ||
      request.method !== "GET" || request.headers.has("Origin") || !acceptsProof(request, env.PROBE_KEY)) return fail(404);
    const params = url.searchParams;
    const names = [...params.keys()];
    const sort = params.get("sort") ?? "relevance";
    const page = Number(params.get("page") ?? "1");
    const rolling = env.BROWSE_ROLLING === '1';
    const extra = rolling && env.BROWSE_EXTENDED === '1' && extraSorts.has(sort);
    const upcomingFallback = rolling && env.BROWSE_UPCOMING_FALLBACK === '1' && sort === 'upcoming';
    // Two 120-character company names can require nine encoded bytes per character.
    const companyScope = !focusedLookup && (params.has('developer') || params.has('publisher'));
    if (url.search.length > (companyScope ? 2816 : 512) || (!focusedLookup && names.some(name => !keys.has(name))) || names.length !== new Set(names).size) return fail(400);
    const discovery = !focusedLookup && isDiscoveryBrowse(params);
    const lookup = discovery ? parseDiscoveryBrowse(params) : rolling && env.CATALOGUE_INDEXED_LOOKUPS === '1'
      ? parseCompactLookup(url.pathname, params) : null;
    if (discovery && !lookup) return fail(400);
    if (discovery && (!rolling || env.CATALOGUE_INDEXED_LOOKUPS !== '1' ||
      env.CATALOGUE_DISCOVERY_BROWSE !== '1')) return fail(503);
    if (!lookup && (focusedLookup || url.search.length > 256 ||
      !(sorts.has(sort) || extra || upcomingFallback) ||
      !Number.isSafeInteger(page) || page < 1 || page > 400 || params.get("q") ||
      params.get("genre") || params.get("year") || (params.get("platform") ?? "All") !== "All" ||
      (params.get("monetization") ?? "All") !== "All")) return fail(400);
    const generation = env.BROWSE_GENERATION;
    const certificate = env.PUBLIC_VISIBILITY_GENERATION;
    const requested = request.headers.get("X-Verdict-Catalogue-Generation");
    if ((!rolling && (!digest.test(generation ?? "") || !digest.test(certificate ?? ""))) || !env.CATALOGUE || !env.VISIBILITY ||
      !env.READ_ADMISSION || !env.CATALOGUE_BURST || !env.CATALOGUE_CLIENT_BURST) return fail(503);
    if (!rolling && requested && requested !== generation) return fail(409);
    const visible = () => visibilityPermitsServing(env.VISIBILITY, certificate, certificate);
    try {
      const [serving, burst, caller] = await Promise.all([rolling || visible(), env.CATALOGUE_BURST.limit({ key: "prepared-browse" }),
        env.CATALOGUE_CLIENT_BURST.limit({ key: request.headers.get("CF-Connecting-IP") ?? "unclassified" })]);
      if (!serving) return fail(503);
      if (!burst.success || !caller.success) return fail(429);
      const lane = lookup?.kind === 'compare' || lookup?.kind === 'activity' ? 'projection' : 'relevance';
      const grant = await reserveCatalogueRead(env.READ_ADMISSION, lane);
      if (!grant.ok) return fail(503);
      if (lookup) {
        const result = await readCompactLookup(env, lookup, requested, grant);
        return result ? leasedReply(JSON.stringify({ success: true, data: result.data }), result.release) : fail(503);
      }
      if (rolling) return await readRollingBrowse(env, sort, page, requested, grant);
      const offset = (page - 1) * 25;
      const result = await env.CATALOGUE.prepare(query).bind(sort, offset, page, sort, generation, Date.now(), offset, offset + 1).all();
      const [row] = result.results;
      const rows = result.meta?.rows_read;
      if (!Number.isSafeInteger(rows) || rows < 0 || rows > grant.hold) {
        await grant.stub.close(grant.start);
        return fail(503);
      }
      if (!result.success || !row || typeof row.body !== "string" || !Number.isSafeInteger(row.expires_at) ||
        !await visible() || Date.now() >= Math.min(row.expires_at, grant.deadline)) return fail(503);
      return new Response(row.body, { headers: { ...headers, "X-Verdict-Catalogue-Generation": generation } });
    } catch {
      return fail(503);
    }
  },
};

export default worker;
