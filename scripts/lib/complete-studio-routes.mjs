import { slugify } from '../../src/lib/utils/slug-format.mjs';
import { isPublicContentAllowed } from '../../src/lib/utils/public-safety.mjs';
import { reviewedGameMetadata, reviewedHubMemberships, valheimDeveloper } from '../../src/lib/utils/reviewed-game-metadata.mjs';
import { withdrawnCatalogueFallback } from '../../src/lib/catalogue-withdrawal-fallback.ts';

// A subset can silently lose a second spelling or an entire game. Plan from
// the complete name projection, then test membership against the approved
// document inventory. This never authorizes publication or changes the ledger.
export function completeStudioRoutes(rows, inventory) {
  if (!Array.isArray(rows) || !Array.isArray(inventory) || !inventory.length ||
      rows.length > 10000 || inventory.length > rows.length) throw Error('Invalid studio scope');
  const selected = new Map(inventory.map(({ id, slug }) => [id, slug]));
  if (selected.size !== inventory.length) throw Error('Duplicate studio source');
  const seen = new Set();
  const slugs = new Set();
  const hubs = new Map();
  // These hubs require additional reviewed aliases outside the raw name index.
  const dynamic = new Set([valheimDeveloper.slug, valheimDeveloper.legacySlug,
    ...reviewedHubMemberships.map(entry => slugify(entry[4]))]);
  for (const row of rows) {
    const { id, slug, developer } = row;
    if (typeof id !== 'string' || !id || typeof slug !== 'string' || !slug ||
        seen.has(id) || slugs.has(slug) || (developer !== null && typeof developer !== 'string'))
      throw Error('Invalid studio source identity');
    seen.add(id);
    slugs.add(slug);
    const included = selected.has(id);
    if (included && selected.get(id) !== slug) throw Error('Studio source drift');
    selected.delete(id);
    if (!developer) continue;
    const key = slugify(developer);
    if (!/^[a-z0-9_-]{1,150}$/.test(key) || dynamic.has(key)) continue;
    if (!included || row.is_adult !== false || !isPublicContentAllowed(row) ||
        withdrawnCatalogueFallback('/game/' + slug) || withdrawnCatalogueFallback('/developers/' + key)) {
      dynamic.add(key);
      continue;
    }
    const credit = reviewedGameMetadata(row).developer;
    if (credit && slugify(credit) !== key) {
      dynamic.add(key);
      dynamic.add(slugify(credit));
      continue;
    }
    if (!row.cover_image) continue;
    if (!hubs.has(key)) hubs.set(key, []);
    hubs.get(key).push(slug);
  }
  if (selected.size) throw Error('Incomplete studio source');
  const studios = [...hubs.keys()].filter(key => !dynamic.has(key)).sort();
  return { studios, members: Object.fromEntries(studios.map(key => [key, hubs.get(key).sort()])) };
}

// A successful render can still be an empty fallback. Check both the initial
// HTML links and the server payload consumed during client navigation.
export function verifyStudioDocument(slug, expected, html, flight) {
  if (!/^[a-z0-9_-]{1,150}$/.test(slug) || !Array.isArray(expected) || !expected.length ||
      expected.some(game => !/^[a-z0-9-]{1,100}$/.test(game)) ||
      new Set(expected).size !== expected.length) throw Error('Invalid studio membership');
  const wanted = JSON.stringify([...expected].sort());
  const links = [...html.toString('utf8').matchAll(/href="\/game\/([^"]+)"/g)].map(match => match[1]);
  if (JSON.stringify([...new Set(links)].sort()) !== wanted) throw Error('Incomplete studio HTML');
  const rows = flight.toString('utf8').split('\n').filter(line => line.includes('"initialHub":'));
  if (rows.length !== 1 || !/^[a-f0-9]+:\[/.test(rows[0])) throw Error('Missing studio payload');
  const tree = JSON.parse(rows[0].slice(rows[0].indexOf(':') + 1));
  // Next 16.5 wraps the prefetched page in a children segment.
  const page = tree[0]?.[0] === 'children' && tree[0][1]?.s === '__PAGE__'
    ? tree[0][1].d?.r?.[3]?.children?.[0] : tree;
  const props = page?.[0] === '$' && page[3];
  const hub = props?.initialHub;
  if (props?.slug !== slug || hub?.gameCount !== expected.length || !Array.isArray(hub.games) ||
      JSON.stringify(hub.games.map(game => game.slug).sort()) !== wanted) {
    throw Error('Studio payload membership mismatch');
  }
}
