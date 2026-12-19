import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const publicFeeds = ['/api/gx/deals', '/api/gx/news/feed'];
const stripRequestHeaders = [
  'authorization', 'proxy-authorization', 'cookie',
  'x-vercel-protection-bypass', 'x-vercel-set-bypass-cookie',
];

// Generate the configuration for an isolated preview archive. The project's
// default vercel.json stays independent of the Cloudflare production hostname.
export function edgePreviewConfig(base) {
  if (base.framework !== 'nextjs' || base.git?.deploymentEnabled !== false ||
      base.crons?.length !== 0 || base.routes || base.rewrites || base.proxy) {
    throw new Error('Review the default Vercel routing before generating the preview');
  }
  return {
    ...base,
    routes: publicFeeds.map(path => ({
      src: `^${path}$`,
      methods: ['GET', 'HEAD'],
      dest: `https://www.verdict.games${path}`,
      transforms: [
        ...stripRequestHeaders.map(key => ({ type: 'request.headers', op: 'delete', target: { key } })),
        { type: 'response.headers', op: 'delete', target: { key: 'set-cookie' } },
        ...['cache-control', 'cdn-cache-control', 'vercel-cdn-cache-control'].map(key => ({
          type: 'response.headers', op: 'set', target: { key }, args: 'private, no-store',
        })),
        { type: 'response.headers', op: 'set', target: { key: 'x-robots-tag' }, args: 'noindex' },
      ],
    })),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const base = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  console.log(JSON.stringify(edgePreviewConfig(base), null, 2));
}
