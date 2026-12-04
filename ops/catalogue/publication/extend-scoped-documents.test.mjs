import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extendCatalogueSitemap, extendScopedDocuments } from './extend-scoped-documents.mjs';

const incumbent = 'a'.repeat(64);
const successor = 'b'.repeat(64);
const predecessor = `let a={documents:[["/game/old","/game/old.html"]],runtime:["/_next/static/old.js"],generation:"${incumbent}"},
b={routes:["/game/old"],shared:["/_next/static/old.js"],generation:"${incumbent}"},
c={publicDocuments:["/game/old"],generation:"${incumbent}"};
export const certificate="${incumbent}";`;

test('extends serving, fallback and runtime inventories while changing the exact certificate literals', () => {
  const { bundle, added } = extendScopedDocuments(predecessor, incumbent, successor,
    ['/game/new', '/developers/studio', '/game/old'], ['/_next/static/new.js']);
  const script = bundle.toString();
  assert.deepEqual(added, ['/game/new', '/developers/studio']);
  assert.equal(script.matchAll(new RegExp(successor, 'g')).toArray().length, 4);
  assert.match(script, /documents:\[\["\/game\/old","\/game\/old\.html"\],\["\/game\/new","\/game\/new\.html"\]/);
  assert.match(script, /publicDocuments:\["\/game\/old","\/game\/new","\/developers\/studio"\]/);
  assert.equal(script.matchAll(/static\/new\.js/g).toArray().length, 2);
  assert.throws(() => extendScopedDocuments(predecessor, incumbent, successor,
    ['/api/auth/me'], ['/_next/static/new.js']), /Unexpected catalogue/);
  assert.throws(() => extendScopedDocuments(predecessor, incumbent, successor,
    ['/game/new'], ['/_next/static/../new.js']), /Unexpected catalogue/);
  assert.throws(() => extendScopedDocuments(predecessor.replace('publicDocuments:["/game/old"]', 'publicDocuments:[]'),
    incumbent, successor, ['/game/new'], []), /expiry fallback inventory/);
});

test('sitemap changes add only missing canonical URLs and preserve incumbent bytes', () => {
  const xml = '<?xml version="1.0"?>\n<urlset><url><loc>https://www.verdict.games/game/old</loc></url>\n</urlset>';
  const additions = ['/game/new', '/developers/studio', '/game/old'];
  const next = extendCatalogueSitemap(xml, additions);
  assert.ok(next.startsWith(xml.replace('</urlset>', '')));
  assert.match(next, /<loc>https:\/\/www\.verdict\.games\/game\/new<\/loc>/);
  assert.match(next, /<loc>https:\/\/www\.verdict\.games\/developers\/studio<\/loc>/);
  assert.equal(extendCatalogueSitemap(next, additions), next);
  assert.throws(() => extendCatalogueSitemap(xml, ['/game/../private']), /Unexpected incumbent/);
});
