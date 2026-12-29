import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { cataloguePathPatterns } from './catalogue-paths.mjs';
import { stageCatalogueClient } from './catalogue-static.mjs';

const digest = (paths) =>
  createHash('sha256')
    .update(JSON.stringify([...paths].sort()))
    .digest('hex');
const hex = /^[0-9a-f]{64}$/;
const header = (key, value) => (value ? { type: 'header', key, value } : { type: 'header', key });

function client({ checked, release, root, manifest }) {
  if (
    typeof release.deployment !== 'string' ||
    ![release.generation, checked.client, release.source].every(
      (value) => typeof value === 'string',
    ) ||
    !/^vgcat-[a-f0-9]{32}$/.test(release.deployment) ||
    checked.deployment !== release.deployment ||
    !hex.test(release.generation) ||
    !hex.test(checked.client) ||
    !hex.test(release.source) ||
    release.source !== checked.digest ||
    checked.routes !== release.files ||
    !Number.isSafeInteger(release.capturedAt) ||
    release.capturedAt <= 0 ||
    release.expires !== release.capturedAt + 21600000
  )
    throw Error('Invalid catalogue receipt');
  return { root, manifest, sha256: checked.client, deployment: release.deployment };
}

// Stage a fresh protected Build Output directory. No public traffic is routed
// here. Only immutable browser files from the prior generation may carry over.
export function stageCataloguePreview(out, current, previous) {
  if (existsSync(out)) throw Error('Output already exists');
  const { graphs, deployment, generation, paths, release } = inspectTrial(current, previous);
  return stageEdge(out, graphs, deployment, generation, paths, release);
}
export function inspectTrial(current, previous) {
  const { release, paths } = current;
  const graphs = [client(current)];
  const { deployment, generation } = release;
  const now = Date.now();
  if (
    !Array.isArray(paths) ||
    release.active !== false ||
    release.capturedAt > now ||
    release.expires <= now ||
    paths.length !== release.files ||
    digest(paths) !== current.checked.pathDigest
  )
    throw Error('Expected a fresh, disabled candidate');
  if (previous) {
    const prior = previous.release;
    if (
      prior.deployment === deployment ||
      prior.generation === generation ||
      prior.capturedAt >= release.capturedAt
    )
      throw Error('Catalogue refresh must advance both version identifiers');
    graphs.push(client(previous));
  }
  return { graphs, deployment, generation, paths, release };
}
function stageEdge(out, graphs, deployment, generation, paths, release) {
  const common = [
    'cookie',
    'authorization',
    'next-action',
    'range',
    'x-http-method-override',
    'x-middleware-subrequest',
    'x-prerender-revalidate',
    'x-vg-origin',
  ].map((k) => header(k));
  common.push({ type: 'query', key: 'rawgId' });
  const history = ['x-verdict-history', 'x-verdict-pilot-generation'].map((k) => header(k));
  const ordinary = [
    'rsc',
    'next-router-segment-prefetch',
    'next-router-state-tree',
    'next-router-prefetch',
    'next-url',
  ].map((k) => header(k));
  const trial = header('x-vg-catalogue-trial', '^' + deployment + '$');
  const routes = [];
  for (const src of cataloguePathPatterns(paths)) {
    const add = (method, has, missing) =>
      routes.push({
        src,
        methods: [method],
        has: [trial, ...has],
        missing: [...common, ...missing],
        dest: '/vgbridge',
      });
    add('GET', [], [...ordinary, ...history]);
    add('GET', [header('rsc', '^1$'), header('x-deployment-id', '^' + deployment + '$')], history);
    add('HEAD', history, ordinary);
  }
  const headers = {
    'Cache-Control': 'private, no-store',
    'X-Robots-Tag': 'noindex, nofollow',
    'X-VG-Control': 'dynamic',
  };
  routes.push(
    { src: '^/(?:game|developers)/.*$', status: 409, headers },
    { handle: 'filesystem' },
    { src: '/(.*)', status: 404, headers },
  );
  const tmp = mkdtempSync(join(dirname(out), '.catalogue-preview-'));
  try {
    const dir = join(tmp, 'functions', 'vgbridge.func');
    mkdirSync(dir, { recursive: true });
    const assets = join(tmp, 'static');
    mkdirSync(assets);
    const stats = stageCatalogueClient(assets, graphs);
    const source = readFileSync(new URL('./catalogue-bridge.mjs', import.meta.url), 'utf8');
    writeFileSync(
      join(dir, 'index.js'),
      source +
        '\nexport default createPreviewBridge(' +
        JSON.stringify({ deployment, generation, paths }) +
        ');\n',
    );
    writeFileSync(
      join(dir, '.vc-config.json'),
      JSON.stringify({ runtime: 'edge', entrypoint: 'index.js' }),
    );
    writeFileSync(join(tmp, 'config.json'), JSON.stringify({ version: 3, routes }));
    if (Date.now() >= release.expires || existsSync(out))
      throw Error('Release changed while staging');
    renameSync(tmp, out);
    return { ...stats, routes: routes.length, deployment, generation };
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true });
    throw err;
  }
}

// Generate a server-only module in a clean preview export. The normal build
// never imports it. The caller supplies the existing Next proxy as fallback.
export function stageNextTrial(out, current, previous, { proxy, configSource }) {
  if (existsSync(out)) throw Error('Output already exists');
  const { graphs, deployment, generation, paths, release } = inspectTrial(current, previous);
  const tmp = mkdtempSync(join(dirname(out), '.next-trial-'));
  try {
    const once = (value, marker, replacement) => {
      if (value.split(marker).length !== 2) throw Error('Unexpected Next preview source');
      return value.replace(marker, replacement);
    };
    if (!proxy.includes('export async function middleware(')) throw Error('Unexpected entry point');
    const guard = '  if (denial) return denial;';
    const options = 'const nextConfig: NextConfig = {';
    if (proxy.includes('trial.mjs') || configSource.includes('skipProxyUrlNormalize'))
      throw Error('Already configured');
    const appProxy = once(
      proxy,
      guard,
      guard +
        '\n  const trialResponse = await catalogueTrial(request);\n  if (trialResponse) return trialResponse;',
    );
    // Next strips Flight headers by default. Preserve them only in this
    // isolated build and retain the application's withdrawal check first.
    const nextConfig = once(configSource, options, options + '\n  skipProxyUrlNormalize: true,');
    mkdirSync(join(tmp, 'src'));
    mkdirSync(join(tmp, 'public'));
    writeFileSync(
      join(tmp, 'src/middleware.ts'),
      "import catalogueTrial from './trial.mjs';\n" + appProxy,
    );
    writeFileSync(join(tmp, 'next.config.ts'), nextConfig);
    const stats = stageCatalogueClient(join(tmp, 'public'), graphs);
    const source = readFileSync(new URL('./catalogue-bridge.mjs', import.meta.url), 'utf8');
    const config = JSON.stringify({ deployment, generation, paths });
    writeFileSync(
      join(tmp, 'src/trial.mjs'),
      source + '\nexport default createNextTrial(' + config + ',' + release.expires + ');\n',
    );
    if (Date.now() >= release.expires || existsSync(out))
      throw Error('Release changed while staging');
    renameSync(tmp, out);
    return { ...stats, deployment, generation };
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true });
    throw err;
  }
}
// Standalone static deployment. A private pack can never be reached via an
// asset-first route, even if CDN path normalization changes.
export function stageCatalogueAssets(out, current, previous) {
  if (existsSync(out)) throw Error('Output already exists');
  const { graphs } = inspectTrial(current, previous);
  const tmp = mkdtempSync(join(dirname(out), '.catalogue-client-'));
  try {
    const dir = join(tmp, 'public');
    mkdirSync(dir);
    const inventory = stageCatalogueClient(dir, graphs);
    const headers = [
      '/vg-catalogue/_next/static/*',
      '  Cache-Control: public, max-age=31536000, immutable',
      '  X-Content-Type-Options: nosniff',
      '  X-Robots-Tag: noindex',
      '',
    ];
    writeFileSync(join(dir, '_headers'), headers.join('\n'), { flag: 'wx' });
    const config = {
      workers_dev: false,
      preview_urls: false,
      assets: { directory: './public', html_handling: 'none', not_found_handling: 'none' },
    };
    writeFileSync(join(tmp, 'wrangler.json'), JSON.stringify(config), { flag: 'wx' });
    renameSync(tmp, out);
    return { ...inventory, current: graphs[0].sha256, previous: graphs[1]?.sha256 ?? null };
  } finally {
    rmSync(tmp, { force: true, recursive: true });
  }
}
