import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const publicFeeds = ['/api/gx/deals', '/api/gx/news/feed'];
const discoveryReads = ['/api/search', '/api/rawg/lists'];
const previewHost = { type: 'host', value: '^verdict-games-[a-z0-9]+-verdict-games-team\\.vercel\\.app$' };
const discoveryExclusions = [
  'authorization', 'proxy-authorization', 'next-action',
  'x-http-method-override', 'x-verdict-publication-projection',
];
const stripRequestHeaders = [
  'authorization', 'proxy-authorization', 'cookie',
  'x-vercel-protection-bypass', 'x-vercel-set-bypass-cookie',
];

// Generate the configuration for an isolated preview archive. The project's
// default vercel.json stays independent of the Cloudflare production hostname.
export function edgePreviewConfig(base, { discovery = false } = {}) {
  // Production grants the project router a single environment name on a
  // local 404. Drop this unused declaration entirely in isolated previews.
  const { routes, ...preview } = base;
  const declaration = [{ src:'^/__vg_catalogue_origin_declaration$', status:404,
    env:['VERDICT_CATALOGUE_ORIGIN_KEY'] }];
  if (base.framework !== 'nextjs' || base.git?.deploymentEnabled !== false ||
      base.crons?.length !== 0 || JSON.stringify(routes) !== JSON.stringify(declaration) || base.rewrites || base.proxy) {
    throw new Error('Review the default Vercel routing before generating the preview');
  }
  const transforms = [
    ...stripRequestHeaders.map(key => ({ type: 'request.headers', op: 'delete', target: { key } })),
    { type: 'response.headers', op: 'delete', target: { key: 'set-cookie' } },
    ...['cache-control', 'cdn-cache-control', 'vercel-cdn-cache-control'].map(key => ({
      type: 'response.headers', op: 'set', target: { key }, args: 'private, no-store',
    })),
    { type: 'response.headers', op: 'set', target: { key: 'x-robots-tag' }, args: 'noindex' },
  ];
  const feeds = publicFeeds.map(path => ({
    src: `^${path}$`, methods: ['GET', 'HEAD'], dest: `https://www.verdict.games${path}`, transforms,
    has: [previewHost],
  }));
  // Match the public opt-in used by the client's discovery requests. Calls
  // carrying account authorization or internal routing headers stay local.
  const catalogue = discovery ? discoveryReads.map(path => ({
    src: `^${path}$`, methods: ['GET'], dest: `https://www.verdict.games${path}`, transforms,
    has: [previewHost, { type: 'header', key: 'x-verdict-public', value: 'discovery' }],
    missing: discoveryExclusions.map(key => ({ type: 'header', key })),
  })) : [];
  return { ...preview, routes: [...feeds, ...catalogue] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const base = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  console.log(JSON.stringify(edgePreviewConfig(base, { discovery: process.argv.includes('--discovery') }), null, 2));
}
