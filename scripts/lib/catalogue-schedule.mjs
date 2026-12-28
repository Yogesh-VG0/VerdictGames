import { createHash } from 'node:crypto';
import {
  existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { catalogueRevision } from '../../src/lib/catalogue-revision.mjs';
import { stageRenewal } from './catalogue-renewal.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = value => hash(JSON.stringify(value));
const hex = /^[a-f0-9]{64}$/;

// Include both browser graphs, pack bytes, disabled bindings and the Worker.
// Never follow a symlink or accept additional files on a later scheduler run.
export function catalogueDeliveryDigest(root) {
  let files = 0, bytes = 0, packs = 0, storage = 0, worker;
  if (!lstatSync(root).isDirectory()) throw Error('Invalid delivery directory');
  function walk(dir, depth, prefix) {
    if (depth > 8 || !lstatSync(dir).isDirectory()) throw Error('Invalid delivery directory');
    return readdirSync(dir).sort().map(name => {
      const path = join(dir, name);
      const stat = lstatSync(path);
      if (stat.isDirectory()) return [name, walk(path, depth + 1, prefix + name + '/')];
      bytes += stat.size;
      if (!stat.isFile() || ++files > 20000 || stat.size > 25 * 1024 ** 2 || bytes > 1024 ** 3)
        throw Error('Invalid delivery file');
      const fingerprint = hash(readFileSync(path));
      if (prefix === 'packs/') {
        if (name !== fingerprint + '.bin') throw Error('Pack content changed');
        packs++;
        storage += stat.size;
      }
      if (prefix + name === 'catalogue/index.mjs') worker = fingerprint;
      return [name, fingerprint];
    });
  }
  const tree = digest(walk(root, 0, ''));
  const receipt = JSON.parse(readFileSync(join(root, 'receipt.json')));
  if (!packs || !worker || receipt.worker.digest !== worker ||
      receipt.worker.files !== packs || receipt.worker.storage !== storage || receipt.active !== false)
    throw Error('Staged delivery differs from receipt');
  return tree;
}

// The pin comes from the independently retained scheduler receipt. A local
// file alone never proves a release was approved, active or still fresh.
export function restoreRenewal(directory, pin) {
  if (typeof pin !== 'string' || !hex.test(pin) || !lstatSync(directory).isDirectory())
    throw Error('Missing renewal pin or directory');
  const state = join(directory, 'private.json');
  const stat = lstatSync(state);
  if (!stat.isFile() || stat.size > 128 * 1024 ** 2) throw Error('Invalid renewal state');
  const bytes = readFileSync(state);
  if (hash(bytes) !== pin) throw Error('Untrusted renewal state');
  const record = JSON.parse(bytes);
  const delivery = join(directory, 'delivery');
  if (record.version !== 1 || record.revision !== catalogueRevision ||
      record.tree !== catalogueDeliveryDigest(delivery)) throw Error('Delivery or revision changed');
  const { current, baseline, pinnedDigest } = record;
  const receipt = JSON.parse(readFileSync(join(delivery, 'receipt.json')));
  const manifest = Buffer.from(current.manifest, 'base64');
  if (digest(baseline) !== pinnedDigest || hash(manifest) !== current.checked.client ||
      receipt.client.current !== current.checked.client || receipt.active !== false ||
      ['generation', 'deployment', 'capturedAt', 'expires'].some(k => receipt[k] !== current.release[k]))
    throw Error('Inconsistent renewal receipt');
  // Use only the files retained by staging, never a path from the old build.
  const root = join(delivery, 'client', 'public', 'vg-catalogue', '_next', 'static');
  return { previous: { ...current, root, manifest }, baseline, pinnedDigest };
}

// Use a new private sibling on each run. Only delivery/client/public and
// delivery/packs are asset roots. Never upload the scheduler directory.
export async function stageScheduledRenewal(out, { prior, ...options }) {
  if (existsSync(out) || ['previous', 'baseline', 'pinnedDigest'].some(k => k in options))
    throw Error('Expected a new scheduler directory and a single source of renewal state');
  if (prior !== undefined && realpathSync(dirname(out)) !== dirname(realpathSync(prior.directory)))
    throw Error('Renewal directories must be private siblings');
  const source = prior === undefined ? {} : restoreRenewal(prior.directory, prior.pin);
  const temp = mkdtempSync(join(dirname(out), '.scheduled-'));
  try {
    const delivery = join(temp, 'delivery');
    const result = await stageRenewal(delivery, { ...options, ...source });
    if (result.skipped) return { ...result, pin: prior.pin };
    const { current, baseline, baselineDigest: pinnedDigest, receipt, reused } = result;
    const bytes = Buffer.from(JSON.stringify({
      version: 1, revision: catalogueRevision, tree: catalogueDeliveryDigest(delivery), baseline, pinnedDigest,
      current: { checked: current.checked, release: current.release, paths: current.paths,
        manifest: current.manifest.toString('base64') },
    }));
    if (bytes.length > 128 * 1024 ** 2) throw Error('Renewal state too large');
    writeFileSync(join(temp, 'private.json'), bytes, { flag: 'wx', mode: 0o600 });
    const pin = hash(bytes);
    if (Date.now() >= receipt.expires || current.paths.some(path => options.withdrawn(path)) || existsSync(out))
      throw Error('Release changed before scheduler handoff');
    renameSync(temp, out);
    return { receipt, reused, pin };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
