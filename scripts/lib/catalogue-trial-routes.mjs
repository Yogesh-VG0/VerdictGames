import { cataloguePathPatterns } from './catalogue-paths.mjs';
import { catalogueIngress, flightFields, dynamicMarker } from './catalogue-ingress.mjs';

const header = (key,value) => ({type:'header',key,...(value && {value})});

// Staging only. Leave Back/Forward on the dynamic revision guard. One
// pinned Flight rule and one asset rule use the Worker's exact indexes.
// The retained origin only accepts these two paths. In particular, a
// client-side navigation away from either page must stay on the main site.
const retainedPaths = ['/game/portal-2','/developers/wooden-crow'];

export function retainedTrialPlan(paths, deployment, previous, pickerPaths = []) {
  // Growth can block a future full rollout without blocking renewal of the
  // two retained documents. Validate the entire inventory in both cases.
  const privateRouteCount = cataloguePathPatterns(paths).length + 2;
  if (!retainedPaths.every(path => paths.includes(path))) throw Error('Missing retained trial document');
  const members = new Set(paths);
  if (!Array.isArray(pickerPaths) || pickerPaths.some(path=>!members.has(path) || !/^\/game\/[a-z0-9-]{1,100}$/.test(path)))
    throw Error('Invalid picker membership');
  const compareRules = pickerPaths.length ? cataloguePathPatterns(pickerPaths).length : 0;
  const combinedRouteCount = privateRouteCount + compareRules;
  return {privateRouteCount, fullTrialFits: privateRouteCount <= 100,
    pickerCount: pickerPaths.length, compareRules, combinedRouteCount, combinedFits:combinedRouteCount<=100,
    retainedTrialCount: retainedTrialRoutes(deployment, 100, previous).length, cataloguePaths: paths.length};
}

export function retainedTrialRoutes(deployment, available = 100, previous) {
  if (previous !== undefined && (typeof previous !== 'string' ||
      !/^vgcat-[a-f0-9]{32}$/.test(previous) || previous === deployment))
    throw Error('Invalid prior client deployment');
  return buildRoutes(retainedPaths, deployment, available, true, previous);
}

export function catalogueTrialRoutes(paths, deployment, available = 100) {
  return buildRoutes(paths, deployment, available, false);
}

// Unmarked navigation requires a distinct origin grant. Only the retained
// pair is eligible. The Worker selects the active graph on each request.
export function retainedPublicRoutes(available = 100) {
  return buildRoutes(retainedPaths, undefined, available, true, undefined, true);
}

// Only after a whole-inventory grant. Keep the exact CDN candidate
// inventory independent of the active Worker identity and admission gate.
export function cataloguePublicRoutes(paths, available = 100, pickers = []) {
  if (!retainedPaths.every(path=>paths.includes(path))) throw Error('Missing verified document pair');
  const members = new Set(paths);
  if (!Array.isArray(pickers) || pickers.some(slug=>typeof slug!=='string' ||
      !/^[a-z0-9-]{1,100}$/.test(slug) || !members.has('/game/'+slug)))
    throw Error('Invalid Compare inventory');
  return buildRoutes(paths, undefined, available, false, undefined, true, pickers);
}

function buildRoutes(paths, deployment, available, retained, previous, ordinary = false, pickers = []) {
  if ((!ordinary && !/^vgcat-[a-f0-9]{32}$/.test(deployment)) || !Number.isSafeInteger(available) ||
      available < 1 || available > 100) throw Error('Invalid route configuration');
  const common = ['x-vg-origin','x-verdict-history','cookie','authorization','range',
    'next-action','x-middleware-subrequest','x-prerender-revalidate','x-vercel-protection-bypass'].map(k=>header(k));
  // An open tab may fetch another immutable chunk after the rules rotate.
  // Only the asset route may forward the prior marker. The origin still
  // checks file membership in that exact manifest.
  const assetMarker = previous ? '^(?:'+deployment+'|'+previous+')$' : '^'+deployment+'$';
  const base = marker => [
    {type:'host',value:'^www\\.verdict\\.games$'},
    ...(!ordinary ? [header('x-vg-catalogue-trial',marker)] : []),
    header('accept-encoding','^(?:[^,]+,)*\\s*[gG][zZ][iI][pP]\\s*(?:,.*)?$'),
  ];
  const create = (src, flight = false, marker = '^'+deployment+'$') => ({
    src, caseSensitive:true, methods:['GET'],
    has: flight ? [...base(marker),header('rsc','^1$'),header('x-deployment-id',
      ordinary ? '^vgcat-[a-f0-9]{32}$' : '^'+deployment+'$')] : base(marker),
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
  if (pickers.length) {
    for (const pattern of cataloguePathPatterns(pickers.map(slug=>'/game/'+slug))) {
      const rule=create('^/(compare)$');
      rule.has.push({type:'query',key:'g1',value:pattern.replace('^/(game/', '^(')});
      // All 16 exclusions are in use. The origin returns multi-selection
      // URLs to the application with a one-way marker, before any pack read.
      rules.push(rule);
    }
  }
  const flight = retained ? '^/(game/portal-2|developers/wooden-crow)$' :
    '^/((?:game|developers)/[a-z0-9_-]{1,150})$';
  rules.push(create(flight,true),
    create('^/(vg-catalogue/_next/static/(?:[a-zA-Z0-9_-]+/)+[a-zA-Z0-9_.-]+[.](?:js|css|png|ico|woff2))$',false,assetMarker));
  if (rules.length > available) throw Error('Insufficient project route capacity');
  return rules;
}
