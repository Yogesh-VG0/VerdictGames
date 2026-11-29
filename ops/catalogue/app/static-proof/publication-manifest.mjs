import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, sep } from "node:path";

const supportPaths = [
  "/", "/about", "/calendar", "/compare", "/deals", "/explore", "/free-to-play",
  "/lists", "/news", "/privacy", "/reviews", "/search", "/terms",
];
const cataloguePath = /^\/(?:game\/[a-z0-9-]{1,100}|developers\/[a-z0-9_-]{1,150})$/;
const runtimeAsset = /^_next\/static\/.*\.(?:js|css|woff2?)$/;
const sha256 = input => createHash("sha256").update(input).digest("hex");
const documentFile = pathname => pathname === "/" ? "index.html" : pathname.slice(1) + ".html";

export function inspectExport(directory, origin, expected) {
  const files = Object.create(null);
  const sitemap = readFileSync(join(directory, "sitemap.xml"), "utf8");
  const links = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, link]) => {
    const url = new URL(link);
    assert.equal(url.href, origin + url.pathname);
    assert.ok(cataloguePath.test(url.pathname) || supportPaths.includes(url.pathname), url.pathname);
    return url.pathname;
  });
  const routes = new Set(links);
  assert.equal(routes.size, links.length, "Duplicate sitemap entries");
  const catalogue = [...routes].filter(path => cataloguePath.test(path)).sort();
  assert.deepEqual(catalogue, [...expected].sort(), "Generation must contain the complete expected catalogue");
  for (const path of supportPaths) assert.ok(routes.has(path), `Missing sitemap entry ${path}`);
  const catalogueFiles = new Set(catalogue.map(documentFile));
  const assets = readdirSync(directory, { recursive: true, withFileTypes: true }).map(entry => {
    assert.ok(entry.isFile() || entry.isDirectory(), "Unexpected asset type");
    return entry.isFile() ? join(entry.parentPath, entry.name).slice(directory.length + 1).split(sep).join("/") : null;
  }).filter(Boolean).filter(path => !/^(?:game|developers)\/.*\.txt$/.test(path)).sort();
  const assetSet = new Set(assets);
  assert.ok(assets.length <= 20_000, "Static Assets file limit");
  for (const path of routes) assert.ok(assetSet.has(documentFile(path)), `Missing document ${path}`);
  for (const asset of assets) {
    if (/^(?:game|developers)\//.test(asset)) assert.ok(catalogueFiles.has(asset), `Unlisted route ${asset}`);
    const absolute = join(directory, asset);
    const size = statSync(absolute).size;
    assert.ok(size <= 25 * 1024 * 1024, `Static Assets size limit for ${asset}`);
    const data = readFileSync(absolute);
    if (asset.endsWith(".html")) {
      const html = data.toString("utf8");
      for (const [, reference] of html.matchAll(/(?:src|href)="\/(_next\/static\/[^"?#]+)"/g)) {
        assert.ok(assetSet.has(decodeURIComponent(reference)), `Missing runtime asset ${reference} referenced by ${asset}`);
      }
    }
    files[asset] = { sha256: sha256(data), size };
  }
  const runtime = sha256(JSON.stringify(Object.entries(files).filter(([name]) => runtimeAsset.test(name))));
  return { schema: 1, origin, generation: sha256(JSON.stringify(files)), runtime, catalogue, files };
}

export function comparePublications(previous, next) {
  assert.equal(previous.schema, next.schema);
  assert.equal(previous.origin, next.origin);
  const added = [];
  const modified = [];
  const removed = [];
  for (const [name, asset] of Object.entries(next.files)) {
    if (!Object.hasOwn(previous.files, name)) added.push(name);
    else if (previous.files[name].sha256 !== asset.sha256) modified.push(name);
  }
  for (const name of Object.keys(previous.files)) {
    if (!Object.hasOwn(next.files, name)) removed.push(name);
  }
  const bytes = [...added, ...modified].reduce((total, name) => total + next.files[name].size, 0);
  return { added, modified, removed, bytes, runtimeChanged: previous.runtime !== next.runtime };
}
