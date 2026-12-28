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
  return { root, manifest, sha256: checked.client };
}

// Stage a fresh protected Build Output directory. No public traffic is routed
// here. Only immutable browser files from the prior generation may carry over.
export function stageCataloguePreview(out, current, previous) {
  if (existsSync(out)) throw Error('Output already exists');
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
