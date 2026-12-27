// Offline Next 16.5 pilot only. Compare the receipt with a separately held copy
// before uploading. This does not establish provider metering or live admission.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pilotWindowReceipt } from './offline-pilot-access.mjs';
import { visibilityExclusions } from '../../src/lib/catalogue-admission.ts';

function requirePilot(condition) {
  if (!condition) throw Error('Unexpected public pilot artifact');
}
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const sorted = values => JSON.stringify([...values].sort());

export function inspectPilot(root, scope) {
  return inspect(root, scope);
}

// Build exactly the assets that were inspected, with no second filesystem read.
// The receipt is retained outside the public asset directory. No staging on
// disk or network is performed here. Expiry comes from the source snapshot.
export function checkedPilotAssets(root, scope, expectedDigest) {
  const assets = new Map();
  const index = {};
  const output = { assets, index };
  const receipt = inspect(root, scope, output);
  requirePilot(receipt.digest === expectedDigest && assets.size <= 20000);
  return { assets, index, buildId: output.buildId, capturedAt: Math.floor(scope.stamp.started / 1000) };
}

// Assemble the local Worker input from the exact bytes that passed inspection.
// Supply the receipt to the separate ledger only after independent review.
// Neither the scope nor the receipt is a public asset or an approval.
export function checkedPilotWindow(root, scope, expectedDigest, audience, window) {
  const { assets, index, capturedAt } = checkedPilotAssets(root, scope, expectedDigest);
  const files = {};
  for (const [path, bytes] of assets) {
    if (!path.startsWith('/_next/static/')) continue;
    requirePilot(bytes.length <= 2097152);
    files[path] = { length: bytes.length, sha: hash(bytes) };
  }
  requirePilot(Object.keys(files).length > 0);
  const input = { index, capturedAt, audience, files, window: structuredClone(window) };
  return { assets, input, receipt: pilotWindowReceipt(input) };
}

// Offline only. Reinspect both source trees against their independent receipts.
// The result always carries a complete new inventory. Retired packs are absent
// from it, even when the previous snapshot is retained for a rollback rehearsal.
export function incrementalPilot(previous, next, now = Date.now()) {
  function checked({ root, scope, digest }) {
    return checkedPilotAssets(root, scope, digest);
  }
  const prior = checked(previous);
  const candidate = checked(next);
  const { assets, index, capturedAt } = candidate;
  requirePilot(previous.scope.head === next.scope.head &&
    sorted(previous.scope.inventory.map(row => row.slug + '/' + row.id)) ===
      sorted(next.scope.inventory.map(row => row.slug + '/' + row.id)) &&
    prior.buildId === previous.scope.head && candidate.buildId === next.scope.head &&
    Number.isSafeInteger(now) && capturedAt > prior.capturedAt &&
    capturedAt <= now && now - capturedAt < 21600000 &&
    sorted(Object.keys(index)) === sorted(Object.keys(prior.index)));
  const staticPaths = map => sorted([...map.keys()].filter(key => key.startsWith('/_next/')));
  requirePilot(staticPaths(prior.assets) === staticPaths(assets));
  const changed = [];
  let changedBytes = 0;
  for (const [key, bytes] of assets) {
    const original = prior.assets.get(key);
    if (original) {
      requirePilot(original.equals(bytes));
      assets.set(key, original);
    } else {
      requirePilot(!key.startsWith('/_next/'));
      changed.push(key);
      changedBytes += bytes.length;
    }
  }
  const retired = [...prior.assets.keys()].filter(key => !assets.has(key));
  return { ...candidate, changed, changedBytes, retired };
}

function inspect(root, { head, inventory, revision, studios = [], stamp, fingerprint, manifest, data, studioFingerprint }, output) {
  requirePilot(Buffer.isBuffer(manifest) && Buffer.isBuffer(data) && hash(manifest) === fingerprint);
  const dataDigest = hash(data);
  requirePilot(revision === visibilityExclusions && /^[a-f0-9]{40}$/.test(head) &&
    Number.isSafeInteger(stamp?.started) && stamp.started > 0 &&
    [stamp.digest, fingerprint, dataDigest, ...(studios.length ? [studioFingerprint] : [])]
      .every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)));
  requirePilot(inventory.length === 12 && new Set(inventory.map(row => row.id)).size === 12 &&
    inventory.every(({id, slug}) => /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id) &&
      /^[a-z0-9-]{1,100}$/.test(slug)) &&
    (!studios.length || sorted(studios) === sorted(['foam-sword','noeye-soft'])));
  const pack = JSON.parse(manifest);
  requirePilot(pack.revision === revision && pack.index.length === inventory.length);
  const ids = new Map();
  let offset = 0;
  for (const [i, {id, slug}] of inventory.entries()) {
    const [key, uuid, start, length, digest] = pack.index[i];
    requirePilot(slug === key && uuid === id && start === offset &&
      Number.isSafeInteger(length) && length > 0 && length <= 256 * 1024);
    const bytes = data.subarray(start, start + length);
    const row = JSON.parse(bytes);
    requirePilot(hash(bytes) === digest && row.slug === key && row.id === uuid);
    ids.set('/game/' + slug, id);
    offset += length;
  }
  requirePilot(offset === data.length && ids.size === 12);
  const expected = inventory.map(row => '/game/' + row.slug).concat(studios.map(name => '/developers/' + name));
  // Run before starting Next. Runtime cache files can contain older route
  // variants which are absent from the build manifest.
  const server = join(root, 'server');
  requirePilot(lstatSync(server).isDirectory());
  if (readdirSync(server).includes('route-cache')) {
    const runtime = join(server, 'route-cache');
    requirePilot(lstatSync(runtime).isDirectory() && !readdirSync(runtime).length);
  }
  const files = {};
  let bodyBytes = 0, blocks8KiB = 0;
  const forbidden = new Set([fingerprint, dataDigest, studioFingerprint]);
  function inspectBytes(bytes) {
    requirePilot(!bytes.includes('.verdict-build') && !forbidden.has(hash(bytes)));
  }
  function read(name, body = false) {
    const path = join(root, name);
    const stat = lstatSync(path);
    requirePilot(stat.isFile() && stat.size > 0 && stat.size <= 4 * 1024 * 1024);
    const bytes = readFileSync(path);
    inspectBytes(bytes);
    files[name] = hash(bytes);
    if (body) {
      bodyBytes += bytes.length;
      blocks8KiB += Math.ceil(bytes.length / 8192);
    }
    return bytes;
  }
  const buildId = read('BUILD_ID').toString('utf8');
  if (output) output.buildId = buildId;
  const {routes} = JSON.parse(read('prerender-manifest.json'));
  requirePilot(sorted(Object.keys(routes).filter(path => /^\/(game|developers)\//.test(path))) === sorted(expected));
  for (const path of expected.sort()) {
    const collection = path.split('/')[1];
    const config = routes[path];
    requirePilot(config.response === 'complete' && config.compute === 'static' &&
      config.initialRevalidateSeconds === 21600 && config.srcRoute === '/' + collection + '/[slug]' &&
      config.dataRoute === path + '.rsc');
    const base = 'server/app' + path;
    const html = read(base + '.html', true);
    requirePilot(html.length === config.htmlSize && html.includes('<link rel="canonical" href="https://www.verdict.games' + path + '"'));
    const flight = read(base + '.rsc', true);
    if (ids.has(path)) {
      requirePilot(html.includes(ids.get(path)) && flight.includes(ids.get(path)));
    }
    const meta = JSON.parse(read(base + '.meta'));
    const prefix = '/' + collection;
    const segments = ['/_tree','/_head','/_index',prefix,prefix + '/$d$slug',prefix + '/$d$slug/__PAGE__'];
    requirePilot(meta.headers['x-nextjs-prerender'] === '1' && sorted(meta.segmentPaths) === sorted(segments));
    const bodies = [html,flight,...segments.map(segment =>
      read(base + '.segments' + segment + '.segment.rsc', true))];
    const offsets = [0];
    for (const body of bodies) offsets.push(offsets.at(-1)+body.length);
    requirePilot(offsets.at(-1)<=2097152);
    if (output) {
      const bytes = Buffer.concat(bodies);
      const sha = hash(bytes);
      output.assets.set('/' + sha + '.bin',bytes);
      output.index[path] = {sha,length:bytes.length,parts:['html','flight',...segments],offsets};
    }
  }
  let traces = 0;
  function trace(name) {
    const path = join(root,name);
    requirePilot(lstatSync(path).isFile());
    const bytes = readFileSync(path);
    const parsed = JSON.parse(bytes);
    requirePilot(Array.isArray(parsed.files) && !JSON.stringify(parsed).includes('.verdict-build'));
    files[name] = hash(bytes);
    traces++;
  }
  function walk(dir) {
    requirePilot(lstatSync(join(root,dir)).isDirectory());
    for (const entry of readdirSync(join(root,dir), {withFileTypes:true}).sort((a,b) => a.name < b.name ? -1 : 1)) {
      requirePilot(!entry.isSymbolicLink() && entry.name !== '.verdict-build');
      const name = dir + '/' + entry.name;
      if (entry.isDirectory()) walk(name);
      else if (dir.startsWith('static')) {
        requirePilot(/^static\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.(?:js|css|woff2|ico|png)$/.test(name));
        const bytes = read(name);
        output?.assets.set('/_next/' + name,bytes);
      } else if (name.endsWith('.nft.json')) {
        trace(name);
      } else if (/^server\/app\/(game|developers)\/.*\.(html|rsc|meta)$/.test(name)) {
        requirePilot(Object.hasOwn(files,name));
      }
    }
  }
  walk('server');
  walk('static');
  requirePilot(traces > 0);
  trace('next-minimal-server.js.nft.json');
  trace('next-server.js.nft.json');
  const digest = hash(JSON.stringify([head,revision,inventory.map(r => [r.id,r.slug]),stamp.started,
    stamp.digest,fingerprint,dataDigest,studioFingerprint,files]));
  return {head,digest,documents:expected.length,bodyBytes,blocks8KiB,traces};
}

// Local comparison for a future PUBLIC build only. Never use on a protected
// preview. Only independently reviewed, identical assets from a build without
// catalogue inputs qualify. No directory-wide exception and no pack access.
export function offlineStaticRouting(assets, reviewed = new Map()) {
  const eligible = [];
  for (const [name, expected] of reviewed) {
    requirePilot(typeof name === 'string' && typeof expected === 'string' &&
      /^[a-f0-9]{64}$/.test(expected) &&
      /^\/_next\/static\/(?:chunks\/[\w-]+\.(?:js|css)|media\/[\w-]+(?:\.[\w-]+)*\.(?:woff2|ico|png))$/.test(name));
    const bytes = assets.get(name);
    if (!bytes) continue;
    requirePilot(Buffer.isBuffer(bytes) && hash(bytes) === expected);
    eligible.push({ name, length: bytes.length });
  }
  // The first pattern reserves every path for the Worker. With more than
  // 99 candidates keep overflow on the authenticated path.
  eligible.sort((a,b) => b.length - a.length || (a.name < b.name ? -1 : 1));
  return eligible.length ? ['/*', ...eligible.slice(0, 99).map(({name}) => '!' + name)] : true;
}
