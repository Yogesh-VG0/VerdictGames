import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { inspectExport } from '../app/static-proof/publication-manifest.mjs';
import { slugify } from '../../../src/lib/utils/slugify.ts';
import { createVisibilityArtifactVerifier } from '../transactions/withdrawal-artifact.mjs';
import { igdbInventoryPath } from './plan-igdb-playtime.mjs';
import { gameApiAssetPath } from './game-api-projections.mjs';

const uuidPattern = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const uuid = new RegExp('^' + uuidPattern + '$');
const gameSlug = /^[a-z0-9-]{1,100}$/;
const developerSlug = /^[a-z0-9_-]{1,150}$/;
const documentPath = /^(?:404|_not-found|index|about|calendar|compare|deals|explore|free-to-play|library|lists|news|privacy|reviews|search|settings|terms)\.html$/;
const supportPath = /^(?:_not-found|about|calendar|compare|deals|explore|free-to-play|library|lists|news|privacy|reviews|search|settings|terms)\//;
const navigationFile = /^__next\.(?:_full|_index|_tree|__PAGE__)\.txt$/;
const runtime = /^_next\/static\/.+\.(?:css|js|woff2?)$/;
const brandAssets = new Set([
  'apple-icon.png', 'favicon.ico', 'file.svg', 'globe.svg', 'icon-192.png', 'icon-32.png',
  'icon-512.png', 'icon-maskable-512.png', 'icon.png', 'manifest.json', 'og-default.png',
  'VERDICT_LOGO_main.png', 'window.svg',
]);
const knownXml = new Set(['sitemap.xml', 'sitemap-catalogue.xml']);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const entities = { sol: '/', bsol: '\\', quot: '"', apos: "'", colon: ':', period: '.', lowbar: '_', amp: '&' };

// RSC JSON strings can be escaped again inside HTML and JS. URL and HTML
// escapes can also hide identifiers in link and embedded-data contexts.
function decodeReferences(input) {
  let current = input;
  const ascii = (matched, number) => Number.isInteger(number) && number >= 32 && number < 127
    ? String.fromCharCode(number)
    : matched;
  for (let pass = 0; pass < 4; pass++) {
    const next = current
      .replace(/\\+(?:u00([0-9a-f]{2})|x([0-9a-f]{2}))/gi, (match, u, x) => ascii(match, parseInt(u ?? x, 16)))
      .replace(/\\+([/"'])/g, '$1')
      .replace(/%([0-9a-f]{2})/gi, (match, hex) => ascii(match, parseInt(hex, 16)))
      .replace(/&(?:#x([0-9a-f]+)|#([0-9]+)|([a-z]+));/gi, (match, hex, decimal, name) =>
        name ? (Object.hasOwn(entities, name.toLowerCase()) ? entities[name.toLowerCase()] : match)
          : ascii(match, hex ? parseInt(hex, 16) : Number(decimal)));
    if (next === current) break;
    current = next;
  }
  return current;
}

export function createIdentityInventory(rows, aliases = {}) {
  assert.ok(Array.isArray(rows) && rows.length, 'Supply independently admitted identities including withdrawals');
  const byId = new Map();
  const bySlug = new Map();
  for (const row of rows) {
    assert.ok(typeof row.id === 'string' && uuid.test(row.id) &&
      typeof row.slug === 'string' && gameSlug.test(row.slug), 'Invalid source identity');
    assert.ok(!byId.has(row.id) && !bySlug.has(row.slug), 'Duplicate source identity');
    byId.set(row.id, row);
    bySlug.set(row.slug, row.id);
  }
  for (const [alias, canonical] of Object.entries(aliases)) {
    const id = bySlug.get(canonical);
    assert.ok(id && gameSlug.test(alias) && !bySlug.has(alias), 'Invalid or conflicting reserved alias');
    bySlug.set(alias, id);
  }
  return { byId, bySlug };
}

export function catalogueDeveloperSlugs(games) {
  return expectedCatalogue(createIdentityInventory(games), [])
    .filter(path => path.startsWith('/developers/')).map(path => path.slice('/developers/'.length));
}

export function expectedCatalogue(inventory, deniedIds) {
  const paths = new Set();
  const denied = new Set(deniedIds);
  for (const id of denied) assert.ok(inventory.byId.has(id), 'Withdrawn UUID is absent from source identity inventory');
  for (const row of inventory.byId.values()) {
    if (denied.has(row.id)) continue;
    paths.add('/game/' + row.slug);
    if (row.developer && row.cover_image) {
      const studio = slugify(row.developer);
      if (developerSlug.test(studio)) paths.add('/developers/' + studio);
    }
  }
  return [...paths].sort();
}

export function extractStaticGameIds(bytes, inventory) {
  const document = decodeReferences(bytes.toString('utf8'));
  const found = new Set();
  for (const [reference] of document.matchAll(new RegExp(uuidPattern, 'gi'))) {
    const id = reference.toLowerCase();
    if (inventory.byId.has(id)) found.add(id);
  }
  for (const [, routeSlug, objectSlug] of document.matchAll(/\/game\/([a-z0-9-]+)|"(?:slug|gameSlug)"\s*:\s*"([a-z0-9-]+)"/gi)) {
    const slug = routeSlug ?? objectSlug;
    const id = inventory.bySlug.get(slug.toLowerCase());
    if (id) found.add(id);
  }
  return [...found];
}

export async function inspectCompactVisibility({ directory, origin, inventory, state, packageHashes }) {
  assert.ok(state.pending === 0, 'Visibility ledger has unconfirmed commands');
  const root = resolve(directory);
  const expected = expectedCatalogue(inventory, state.denied);
  // Refuse physical compact sidecars rather than silently excluding them.
  for (const directory of ['game', 'developers']) {
    for (const path of readdirSync(join(root, directory), { recursive: true, withFileTypes: true })) {
      assert.ok(path.isFile() && path.name.endsWith('.html'), 'Unexpected physical catalogue payload');
    }
  }
  const publication = inspectExport(root, origin, expected);
  if (publication.files['sitemap-catalogue.xml']) {
    assert.equal(publication.files['sitemap-catalogue.xml'].sha256, publication.files['sitemap.xml'].sha256,
      'Published catalogue sitemap differs from the inspected sitemap');
  }
  const entries = Object.entries(publication.files).map(([path, { sha256 }]) => ({ path, sha256 }));
  if (packageHashes) assert.deepEqual(Object.fromEntries(entries.map(({ path, sha256 }) => [path, sha256])), packageHashes);
  const gameIdsByFile = new Map();
  const rejectUnknownAsset = path => assert.fail('Unclassified static asset ' + path);
  const verify = createVisibilityArtifactVerifier({
    requiredPaths: () => entries.map(entry => entry.path),
    readBytes: (_, path) => readFileSync(join(root, path)),
    embeddedGameIds(path, bytes) {
      let ids = [];
      if (path.endsWith('.html') || /\.(?:txt|xml|json|svg|js|css)$/.test(path)) {
        ids = extractStaticGameIds(bytes, inventory);
        gameIdsByFile.set(path, ids);
      }
      const game = /^game\/([a-z0-9-]+)\.html$/.exec(path);
      if (game) {
        const id = inventory.bySlug.get(game[1]);
        assert.ok(id && bytes.includes(id), 'Game document is missing its source UUID: ' + path);
      }
      const api = gameApiAssetPath.exec(path);
      if (api) {
        const id = inventory.bySlug.get(api[1]);
        assert.ok(id, 'Game API is missing its source identity: ' + path);
        ids = [...new Set([...ids, id])];
        gameIdsByFile.set(path, ids);
      }
      if (path.endsWith('.html')) {
        if (!game && !/^developers\/[a-z0-9_-]+\.html$/.test(path) && !documentPath.test(path)) rejectUnknownAsset(path);
      } else if (path.endsWith('.txt')) {
        if (path.includes('/')) {
          const remaining = path.replace(supportPath, '');
          const segmentPayload = '__next.' + path.split('/')[0] + '/__PAGE__.txt';
          if (remaining === path || (!navigationFile.test(remaining) && remaining !== segmentPayload)) rejectUnknownAsset(path);
        } else if (path !== 'robots.txt' && !navigationFile.test(path) && !documentPath.test(path.replace(/\.txt$/, '.html'))) {
          rejectUnknownAsset(path);
        }
      } else if (!knownXml.has(path) && !brandAssets.has(path) && !runtime.test(path) && path !== igdbInventoryPath && !api) {
        rejectUnknownAsset(path);
      }
      return ids;
    },
  });
  const certificate = await verify({ entries }, state);
  return { ...certificate, assetGeneration: publication.generation, assets: entries.length, catalogue: expected.length,
    textFiles: gameIdsByFile.size, gameIdsByFile };
}

export function readPublicProjection(file, expectedSha256) {
  assert.match(expectedSha256 ?? '', /^[0-9a-f]{64}$/, 'Supply an independently reviewed projection digest');
  const bytes = readFileSync(file);
  assert.equal(hash(bytes), expectedSha256, 'Public projection digest mismatch');
  return JSON.parse(bytes).games;
}
