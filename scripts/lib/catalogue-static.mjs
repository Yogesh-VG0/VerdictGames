import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const pathPattern = /^(?:chunks\/[a-zA-Z0-9_-]+\.(?:js|css)|media\/[a-zA-Z0-9_.-]+\.(?:woff2|png|ico)|[a-f0-9]{40}\/_(?:buildManifest|ssgManifest|clientMiddlewareManifest)\.js)$/;
const sensitive = /fixture-only|127\.0\.0\.1:54321|sb_secret_[a-zA-Z0-9_-]{10}|service_role|\.verdict-build|-----BEGIN [A-Z ]*PRIVATE KEY/;

export function clientEntries(manifest, sha256) {
  if (!Buffer.isBuffer(manifest) || manifest.length > 256 * 1024 || digest(manifest) !== sha256)
    throw Error('Invalid release receipt');
  const entries = JSON.parse(manifest.toString('utf8'));
  if (!Array.isArray(entries) || !entries.length || entries.length > 512) throw Error('Invalid client inventory');
  const seen = new Set();
  for (const entry of entries) {
    if (!Array.isArray(entry) || entry.length !== 2) throw Error('Invalid client entry');
    const [path] = entry;
    if (typeof path !== 'string' || !pathPattern.test(path) || path.includes('..') || seen.has(path))
      throw Error('Unexpected client path');
    seen.add(path);
  }
  return entries;
}

function verifyText(bytes) {
  const text = bytes.toString('utf8');
  if (sensitive.test(text)) throw Error('Unsafe catalogue client data');
  for (const match of text.matchAll(/eyJ[\w-]{8,}\.([\w-]{15,})\.[\w-]{16,}/g)) {
    const claims = JSON.parse(Buffer.from(match[1], 'base64url').toString());
    if (claims.role !== 'anon' || claims.iss !== 'supabase' || claims.sub) throw Error('Non-public client identity');
  }
}

// Run against a clean, isolated release tree. Each graph must come from a
// previously inspected build. Supply manifest digests from the release receipt.
// An existing public directory is never overwritten, including on rollback.
export function stageCatalogueClient(publicDir, graphs) {
  if (!Array.isArray(graphs) || graphs.length < 1 || graphs.length > 2 ||
      !lstatSync(publicDir).isDirectory() || readdirSync(publicDir).some(n => n.toLowerCase() === 'vg-catalogue')) {
    throw Error('Expected a clean public release directory and one or two graphs');
  }
  const assets = new Map();
  let size = 0;
  for (const { root, manifest, sha256 } of graphs) {
    if (!lstatSync(root).isDirectory()) throw Error('Invalid release receipt');
    for (const [path, expected] of clientEntries(manifest, sha256)) {
      if (!lstatSync(join(root, path.split('/')[0])).isDirectory()) throw Error('Invalid client directory');
      const file = join(root, path);
      const stat = lstatSync(file);
      if (!stat.isFile() || !stat.size || stat.size > 2097152) throw Error('Invalid client file');
      const bytes = readFileSync(file);
      if (digest(bytes) !== expected) throw Error('Client digest mismatch');
      if (/\.(?:css|js)$/.test(path)) verifyText(bytes);
      if (assets.has(path)) {
        if (!assets.get(path).equals(bytes)) throw Error('Conflicting client generations');
        continue;
      }
      size += bytes.length;
      if (size > 32 * 1024 * 1024) throw Error('Client staging budget exceeded');
      assets.set(path, bytes);
    }
  }
  const tmp = mkdtempSync(join(publicDir, '.catalogue-'));
  try {
    for (const [path, bytes] of assets) {
      const dir = join(tmp, '_next', 'static');
      mkdirSync(join(dir, path.split('/')[0]), { recursive: true });
      writeFileSync(join(dir, path), bytes, { flag: 'wx' });
    }
    renameSync(tmp, join(publicDir, 'vg-catalogue'));
  } finally {
    rmSync(tmp, { force: true, recursive: true });
  }
  return { files: assets.size, bytes: size };
}
