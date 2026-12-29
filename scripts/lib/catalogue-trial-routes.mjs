import { cataloguePathPatterns } from './catalogue-paths.mjs';
import { catalogueIngress, flightFields, dynamicMarker } from './catalogue-ingress.mjs';

const header = (key,value) => ({type:'header',key,...(value && {value})});

// Staging only. Leave Back/Forward on the dynamic revision guard. One
// pinned Flight rule and one asset rule use the Worker's exact indexes.
// The retained origin only accepts these two paths. In particular, a
// client-side navigation away from either page must stay on the main site.
const retainedPaths = ['/game/portal-2','/developers/wooden-crow'];

export function retainedTrialPlan(paths, deployment) {
  // Growth can block a future full rollout without blocking renewal of the
  // two retained documents. Validate the entire inventory in both cases.
  const privateRouteCount = cataloguePathPatterns(paths).length + 2;
  if (!retainedPaths.every(path => paths.includes(path))) throw Error('Missing retained trial document');
  return {privateRouteCount, fullTrialFits: privateRouteCount <= 100,
    retainedTrialCount: retainedTrialRoutes(deployment).length, cataloguePaths: paths.length};
}

export function retainedTrialRoutes(deployment, available = 100) {
  return buildRoutes(retainedPaths, deployment, available, true);
}

export function catalogueTrialRoutes(paths, deployment, available = 100) {
  return buildRoutes(paths, deployment, available, false);
}

function buildRoutes(paths, deployment, available, retained) {
  if (!/^vgcat-[a-f0-9]{32}$/.test(deployment) || !Number.isSafeInteger(available) ||
      available < 1 || available > 100) throw Error('Invalid route configuration');
  const common = ['x-vg-origin','x-verdict-history','cookie','authorization','range',
    'next-action','x-middleware-subrequest','x-prerender-revalidate','x-vercel-protection-bypass'].map(k=>header(k));
  const base = [
    {type:'host',value:'^www\\.verdict\\.games$'},
    header('x-vg-catalogue-trial','^'+deployment+'$'),
    header('accept-encoding','^(?:[^,]+,)*\\s*[gG][zZ][iI][pP]\\s*(?:,.*)?$'),
  ];
  const create = (src, flight = false) => ({
    src, caseSensitive:true, methods:['GET'],
    has: flight ? [...base,header('rsc','^1$'),header('x-deployment-id','^'+deployment+'$')] : base,
    // A valid router prefetch also carries RSC. The origin independently
    // rejects a stray prefetch header. Reserve one of 16 exclusions for
    // the one-way dynamic marker, including on Flight and static requests.
    missing: [...common, {type:'query',key:dynamicMarker}, {type:'query',key:'rawgId'}, ...(flight ? [] :
      ['rsc','x-deployment-id',...flightFields].filter(k=>k!=='next-router-prefetch').map(k=>header(k)))],
    dest:catalogueIngress+'/$1', respectOriginCacheControl:true,
    transforms:[{type:'request.headers',op:'set',target:{key:'x-vg-origin'},
      args:'$VERDICT_CATALOGUE_ORIGIN_KEY',env:['VERDICT_CATALOGUE_ORIGIN_KEY']}],
  });
  const rules = cataloguePathPatterns(paths).map(src=>create(src));
  const flight = retained ? '^/(game/portal-2|developers/wooden-crow)$' :
    '^/((?:game|developers)/[a-z0-9_-]{1,150})$';
  rules.push(create(flight,true),
    create('^/(vg-catalogue/_next/static/(?:[a-zA-Z0-9_-]+/)+[a-zA-Z0-9_.-]+[.](?:js|css|png|ico|woff2))$'));
  if (rules.length > available) throw Error('Insufficient project route capacity');
  return rules;
}
