// SSO-protected trial only. Never proxy arbitrary requests or caller credentials.
const origin = 'https://verdictgames-catalogue-release.yogeshvadivel456.workers.dev';
const closed = (status, stage) =>
  new Response(null, {
    status,
    headers: {
      'cache-control': 'private, no-store',
      'x-robots-tag': 'noindex',
      'x-vg-bridge': stage,
    },
  });
export function createPreviewBridge({ deployment, generation, paths }, send = fetch) {
  if (
    !/^vgcat-[a-f0-9]{32}$/.test(deployment) ||
    !/^[a-f0-9]{64}$/.test(generation) ||
    !Array.isArray(paths) ||
    !paths.length ||
    paths.length > 20000 ||
    paths.some(
      (path) =>
        typeof path !== 'string' ||
        !/^\/(?:game\/[a-z0-9_-]{1,100}|developers\/[a-z0-9_-]{1,150})$/.test(path),
    )
  )
    throw Error('Invalid catalogue manifest');
  const routes = new Set(paths);
  if (routes.size !== paths.length) throw Error('Duplicate catalogue route');
  return async function bridge(req) {
    const h = req.headers,
      url = new URL(req.url);
    if (
      process.env.VERCEL_ENV !== 'preview' ||
      h.get('x-vg-catalogue-trial') !== deployment ||
      !routes.has(url.pathname) ||
      !['GET', 'HEAD'].includes(req.method) ||
      [
        'authorization',
        'cookie',
        'next-action',
        'range',
        'x-vg-origin',
        'x-prerender-revalidate',
        'x-http-method-override',
        'x-middleware-subrequest',
      ].some((k) => h.has(k))
    )
      return closed(404, 'selection');
    const history = req.method === 'HEAD',
      rsc = h.get('rsc');
    if (url.search && !(rsc === '1' && /^\?_rsc=[a-zA-Z0-9_-]{1,96}$/.test(url.search)))
      return closed(409, 'query');
    if (
      history !== h.has('x-verdict-history') ||
      history !== h.has('x-verdict-pilot-generation') ||
      (rsc !== null && (history || rsc !== '1' || h.get('x-deployment-id') !== deployment)) ||
      (!rsc &&
        [
          'next-router-segment-prefetch',
          'next-router-prefetch',
          'next-router-state-tree',
          'next-url',
        ].some((k) => h.has(k)))
    )
      return closed(409, 'version');
    const key = process.env.VERDICT_CATALOGUE_ORIGIN_KEY;
    if (!/^[a-f0-9]{64}$/.test(key ?? '')) return closed(503, 'configuration');
    if (h.has('x-vg-readiness')) {
      const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
      return closed(
        Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('') ===
          h.get('x-vg-readiness')
          ? 204
          : 403,
        'ready',
      );
    }
    const payload = [
      url.pathname,
      deployment,
      history ? h.get('x-verdict-pilot-generation') : generation,
      history ? 'history' : rsc ? 'flight' : 'doc',
      h.get('next-router-segment-prefetch'),
      h.get('x-verdict-history'),
      'identity',
    ];
    const body = JSON.stringify(payload);
    if (body.length > 1024) return closed(409, 'input');
    try {
      const res = await send(origin + '/internal/catalogue', {
        method: 'POST',
        headers: new Headers({
          'x-vg-origin': key,
          'content-type': 'application/json',
          'accept-encoding': 'identity',
        }),
        body,
        redirect: 'manual',
        cache: 'no-store',
        signal: AbortSignal.timeout(5500),
      });
      if (
        res.headers.has('location') ||
        res.headers.has('set-cookie') ||
        res.headers.get('cache-control') !== 'private, no-store'
      )
        return closed(503, 'policy');
      // Distinguish a private origin denial from a changed representation.
      // Never send arbitrary origin headers or the denial body to the caller.
      if (res.status === 404) {
        const stage = res.headers.get('x-vg-stage');
        const known = ['origin', 'missing', 'format', 'different', 'input', 'route', 'dispatch'];
        return closed(503, known.includes(stage) ? 'denied-' + stage : 'denied');
      }
      if (history) {
        if (
          res.status !== 204 ||
          !/^[1-9]\d*\.[a-f0-9]{64}$/.test(res.headers.get('x-verdict-revision') ?? '') ||
          res.headers.get('x-verdict-history') !== h.get('x-verdict-history') ||
          res.headers.get('x-verdict-pilot-generation') !== generation ||
          h.get('x-verdict-pilot-generation') !== generation
        )
          return closed(503, 'history');
      } else if (
        res.status !== 200 ||
        (!rsc && res.headers.get('server-timing') !== 'verdict-pilot;desc="' + generation + '"') ||
        res.headers.get('x-nextjs-deployment-id') !== deployment ||
        !(res.headers.get('content-type') || '').startsWith(rsc ? 'text/x-component' : 'text/html')
      )
        return closed(503, 'content');
      const headers = new Headers({
        'x-robots-tag': 'noindex',
        'cdn-cache-control': 'no-store',
        'vercel-cdn-cache-control': 'no-store',
      });
      for (const k of [
        'content-type',
        'cache-control',
        'x-verdict-history',
        'x-verdict-pilot-generation',
        'x-nextjs-deployment-id',
        'referrer-policy',
        'content-security-policy',
        'strict-transport-security',
        'x-content-type-options',
        'permissions-policy',
        'x-frame-options',
        'vary',
      ])
        if (res.headers.has(k)) headers.set(k, res.headers.get(k));
      // The history guard reads this marker from the original navigation,
      // then verifies the current revision on a new, uncacheable HEAD.
      if (history) headers.set('x-verdict-revision', res.headers.get('x-verdict-revision'));
      else if (!rsc) headers.set('server-timing', res.headers.get('server-timing'));
      return new Response(history ? null : res.body, { status: res.status, headers });
    } catch {
      return closed(503, 'transport');
    }
  };
}

// Only called by a separately staged Next preview. A null result resumes the
// ordinary Next proxy, including mutation, visibility and session checks.
export function createNextTrial(candidate, expires, send) {
  const dispatch = createPreviewBridge(candidate, send);
  const paths = new Set(candidate.paths);
  return async function trial(req) {
    const h = req.headers;
    const url = new URL(req.url);
    if (
      process.env.VERCEL_ENV !== 'preview' ||
      (h.has('x-vg-catalogue-trial')
        ? h.get('x-vg-catalogue-trial') !== candidate.deployment
        : process.env.VERDICT_CATALOGUE_BROWSER_GENERATION !== candidate.generation) ||
      !paths.has(url.pathname) ||
      !['GET', 'HEAD'].includes(req.method)
    )
      return null;

    // An ordinary Next document may share a pathname with a packaged page.
    // Only its own middleware may confirm the live revision on Back/Forward.
    const packaged = h.has('x-verdict-pilot-generation');
    if (req.method === 'HEAD' && !packaged) return null;
    if (packaged && h.get('x-verdict-pilot-generation') !== candidate.generation)
      return closed(503, 'history');
    const history = h.has('x-verdict-history') || packaged;
    const decline = () => (history ? closed(503, 'history') : null);
    if (
      [
        'authorization',
        'cookie',
        'next-action',
        'range',
        'x-vg-origin',
        'x-prerender-revalidate',
        'x-http-method-override',
        'x-middleware-subrequest',
      ].some((key) => h.has(key)) ||
      !Number.isSafeInteger(expires) ||
      Date.now() >= expires
    )
      return decline();

    // A normal browser does not repeat a test header on reload, Flight or
    // history requests. Only a preview pinned to this generation opts in.
    const bridge = () => {
      const headers = new Headers(h);
      headers.set('x-vg-catalogue-trial', candidate.deployment);
      return dispatch({ method: req.method, url: req.url, headers });
    };
    if (history) return bridge();
    if (req.method !== 'GET') return null;
    if (h.has('rsc')) {
      if (
        h.get('rsc') !== '1' ||
        h.get('x-deployment-id') !== candidate.deployment ||
        (url.search && !/^\?_rsc=[a-zA-Z0-9_-]{1,96}$/.test(url.search))
      )
        return null;
    } else if (
      url.search ||
      [
        'next-router-segment-prefetch',
        'next-router-prefetch',
        'next-router-state-tree',
        'next-url',
        'x-deployment-id',
      ].some((key) => h.has(key))
    )
      return null;
    // A denial or failed live visibility check must never retry through Next.
    return bridge();
  };
}
