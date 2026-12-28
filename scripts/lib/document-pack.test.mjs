import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { packDocuments, openDocuments } from './document-pack.mjs';

const inventory = [
  { slug: 'one', id: '1' },
  { slug: 'two', id: '2' },
];
const records = inventory.map((r, i) => ({ ...r, title: i ? 'B' : 'Á⭐' }));
const input = { inventory, records, columns: ['slug', 'id', 'title'], revision: 'a'.repeat(64) };
test('requires exact inventory, unique IDs and complete projection', () => {
  for (const replacement of [
    { records: records.slice(1) },
    { inventory: [inventory[1], inventory[1]] },
    { records: [records[0], records[0]] },
    { revision: '' },
    { records: [records[0], { ...records[1], id: '3' }] },
    { records: [records[0], { ...records[1], private: true }] },
    { records: [records[0], { ...records[1], title: undefined }] },
    { records: [records[0], { ...records[1], title: 'a'.repeat(262144) }] },
  ])
    assert.throws(() => packDocuments({ ...input, ...replacement }));
  assert.deepEqual(packDocuments(input), packDocuments({ ...input, records: records.toReversed() }));
});

test('concurrent UTF-8 reads and fail-closed integrity checks', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'vg-pack-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'rows.bin');
  const { data, manifest, fingerprint } = packDocuments(input);
  const expected = { revision: input.revision, fingerprint };
  await writeFile(path, data);
  await assert.rejects(
    openDocuments(path, manifest, { ...expected, revision: 'b'.repeat(64) }),
    /revision/,
  );
  await assert.rejects(openDocuments(path, manifest.subarray(1), expected), /manifest/);
  const file = await openDocuments(path, manifest, expected);
  try {
    assert.deepEqual(await Promise.all(inventory.map((row) => file.read(row.slug))), records);
    await assert.rejects(file.read('other'), /Unknown/);
  } finally {
    await file.close();
  }
  data[5] ^= 1;
  await writeFile(path, data);
  const changed = await openDocuments(path, manifest, expected);
  try {
    await assert.rejects(changed.read('one'), /changed/);
  } finally {
    await changed.close();
  }
  await writeFile(path, data.subarray(1));
  await assert.rejects(openDocuments(path, manifest, expected), /size/);
});
