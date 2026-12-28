import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { compileCatalogueRoutes, decodeCatalogueRoute } from './catalogue-routes.mjs';

const hash = b => createHash('sha256').update(b).digest('hex');

function release() {
  const revision = '4.' + hash('exclusions');
  const capturedAt = 1798441895991;
  const index = {};
  const assets = new Map();
  for (const prefix of ['/game', '/developers']) {
    const parts = ['html', 'flight', '/_tree', '/_head', '/_index', prefix,
      prefix + '/$d$slug', prefix + '/$d$slug/__PAGE__'];
    const bodies = parts.map(part => Buffer.from(prefix + part));
    const lengths = bodies.map(b => b.length);
    const offsets = [0];
    const file = Buffer.concat(bodies.map(b => {
      const bytes = gzipSync(b);
      offsets.push(offsets.at(-1) + bytes.length);
      return bytes;
    }));
    const sha = hash(file);
    assets.set('/' + sha + '.bin', file);
    index[prefix + '/example'] = { encoding: 'gzip', lengths, sha, length: file.length, parts, offsets };
  }
  return { index, assets, revision, capturedAt, withdrawn: () => false,
    generation: hash(JSON.stringify([revision, capturedAt, index])) };
}

test('reconstruct both document families from the compact lookup', () => {
  const args = release();
  const { table, parts } = compileCatalogueRoutes(args);
  assert.equal(Object.getPrototypeOf(table), null);
  for (const [route, entry] of Object.entries(args.index)) {
    assert.deepEqual(decodeCatalogueRoute(table[route], parts), entry);
  }
});

test('reject stale approval, withdrawals, extra files and path substitutions', () => {
  const r = release();
  assert.throws(() => compileCatalogueRoutes({ ...r, capturedAt: r.capturedAt + 1 }), /generation/);
  assert.throws(() => compileCatalogueRoutes({ ...r, withdrawn: k => k.startsWith('/developers/') }), /route/);
  assert.throws(() => compileCatalogueRoutes({ ...r, assets: new Map() }), /release/);
  const entry = r.index['/game/example'];
  delete r.index['/game/example'];
  r.index['/game/different'] = entry;
  assert.throws(() => compileCatalogueRoutes(r), /generation/);
  r.index['/game/../admin'] = entry;
  delete r.index['/game/different'];
  assert.throws(() => compileCatalogueRoutes(r), /route/);
});

test('reject corrupt bodies, invalid lengths and changed segment ordering', () => {
  const r = release();
  const entry = r.index['/game/example'];
  entry.offsets[1] = 0;
  assert.throws(() => compileCatalogueRoutes(r), /offsets/);
  const changed = release();
  changed.index['/game/example'].parts.reverse();
  assert.throws(() => compileCatalogueRoutes(changed), /segments/);
  const corrupt = release();
  corrupt.assets.values().next().value[0] ^= 1;
  assert.throws(() => compileCatalogueRoutes(corrupt), /file/);
  const mismatch = release();
  mismatch.index['/game/example'].lengths[0]++;
  assert.throws(() => compileCatalogueRoutes(mismatch), /body/);
});
