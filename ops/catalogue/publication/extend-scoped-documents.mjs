import assert from 'node:assert/strict';

const generation = /^[0-9a-f]{64}$/;
const catalogueRoute = /^\/(?:game\/[a-z0-9-]{1,100}|developers\/[a-z0-9_-]{1,150})$/;
const runtimeAsset = /^\/_next\/static\/[a-zA-Z0-9_./\[\]-]+\.(?:js|css|woff2?|ttf)$/;
const origin = 'https://www.verdict.games';

function reviewedArray(source, key) {
  const marker = key + ':[';
  const found = source.indexOf(marker);
  assert.ok(found !== -1 && found === source.lastIndexOf(marker), 'Unexpected Worker ' + key + ' inventory');
  const start = found + key.length + 1;
  let depth = 0;
  let quoted = false;
  for (let end = start; end < source.length; end++) {
    const char = source[end];
    if (quoted && char === '\\') { end++; continue; }
    if (char === '"') quoted = !quoted;
    if (quoted) continue;
    if (char === '[') depth++;
    if (char === ']' && --depth === 0) return { key, start, end: end + 1, values: JSON.parse(source.slice(start, end + 1)) };
  }
  throw new Error('Unterminated Worker ' + key + ' inventory');
}

export function extendScopedDocuments(bundle, incumbent, successor, paths, immutableRuntime) {
  assert.ok(Buffer.byteLength(bundle) <= 6 * 1024 * 1024 && generation.test(incumbent) && generation.test(successor) &&
    incumbent !== successor && paths.length <= 16 && new Set(paths).size === paths.length && paths.every(path => catalogueRoute.test(path)) &&
    immutableRuntime.length <= 256 && new Set(immutableRuntime).size === immutableRuntime.length &&
    immutableRuntime.every(path => runtimeAsset.test(path) && path.split('/').every(segment => segment !== '.' && segment !== '..')),
  'Unexpected catalogue document or runtime additions');
  const [documents, routes, runtime, shared, fallback] =
    ['documents', 'routes', 'runtime', 'shared', 'publicDocuments'].map(key => reviewedArray(bundle, key));
  const existing = new Map(documents.values);
  assert.ok(existing.size === documents.values.length && documents.values.every(([route, asset]) =>
    catalogueRoute.test(route) && asset === route + '.html'), 'The live Worker document map differs from the approved layout');
  assert.deepEqual([...existing.keys()].sort(), [...routes.values].sort(), 'Worker serving and fallback inventory diverge');
  assert.deepEqual([...existing.keys()].sort(), [...fallback.values].sort(), 'Worker expiry fallback inventory diverges');
  assert.deepEqual(runtime.values, shared.values, 'Worker runtime and fallback inventory diverge');
  const added = paths.filter(path => !existing.has(path));
  documents.values.push(...added.map(path => [path, path + '.html']));
  routes.values.push(...added);
  fallback.values.push(...added);
  const additions = immutableRuntime.filter(path => !runtime.values.includes(path));
  runtime.values.push(...additions);
  shared.values.push(...additions);
  for (const { start, end, values } of [documents, routes, runtime, shared, fallback].sort((a, b) => b.start - a.start)) {
    bundle = bundle.slice(0, start) + JSON.stringify(values) + bundle.slice(end);
  }
  const generations = bundle.split(incumbent);
  assert.equal(generations.length, 5, 'Worker generation literals are not the reviewed layout');
  return { bundle: Buffer.from(generations.join(successor)), added };
}

export function extendCatalogueSitemap(xml, additions) {
  assert.ok(Buffer.byteLength(xml) <= 2 * 1024 * 1024 && xml.startsWith('<?xml ') && xml.trimEnd().endsWith('</urlset>') &&
    xml.indexOf('</urlset>') === xml.lastIndexOf('</urlset>') && additions.length <= 16 &&
    additions.every(path => catalogueRoute.test(path)) && new Set(additions).size === additions.length,
  'Unexpected incumbent catalogue sitemap or route additions');
  const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
  const existing = new Set(urls);
  assert.ok(urls.length > 0 && urls.length <= 49_984 && existing.size === urls.length &&
    urls.every(url => url.startsWith(origin + '/')), 'Unexpected incumbent sitemap URL inventory');
  const entries = additions.filter(path => !existing.has(origin + path)).map(path => `<url><loc>${origin}${path}</loc></url>`);
  return xml.replace('</urlset>', entries.join('\n') + (entries.length ? '\n' : '') + '</urlset>');
}
