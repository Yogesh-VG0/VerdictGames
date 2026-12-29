import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { clientEntries } from './catalogue-static.mjs';

// Prepare independent origin assets locally. Never point ordinary traffic at
// the private service while its replacement is being tested or rolled back.
export function stageRetainedAssets(root, destination, packs, graphs, receipt, inventory) {
  root=resolve(root);
  assert.ok(!existsSync(destination) && receipt.active === false);
  assert.equal(packs.length,2);
  assert.equal(new Set(packs).size,2);
  // Only include packs referenced by the verified document index. Never
  // infer eligibility from a directory listing or copy runner scratch files.
  if (inventory !== undefined) {
    assert.ok(Array.isArray(inventory) && packs.every(sha=>inventory.includes(sha)));
    assert.equal(inventory.length,receipt.worker.files);
    assert.equal(new Set(inventory).size,inventory.length);
    packs=inventory;
  }
  assert.deepEqual(graphs.map(g=>g.sha256),[receipt.client.current,...(receipt.client.previous ? [receipt.client.previous] : [])]);
  const files=new Map();
  for (const sha of packs) {
    assert.match(sha,/^[0-9a-f]{64}$/);
    files.set(sha+'.bin',sha);
  }
  for (const graph of graphs) {
    for (const [name,sha] of clientEntries(graph.manifest,graph.sha256)) {
      const path='vg-catalogue/_next/static/'+name;
      if (files.has(path)) assert.equal(files.get(path),sha);
      files.set(path,sha);
    }
  }
  assert.equal(files.size,receipt.client.files+packs.length);
  assert.ok(files.size<=20000 && lstatSync(root).isDirectory());
  const tmp=mkdtempSync(destination+'-');
  let clientBytes=0;
  try {
    for (const [name,digest] of files) {
      const path=join(root,name);
      for (let dir=dirname(path);dir!==root;dir=dirname(dir)) {
        assert.ok(dir!==dirname(dir) && lstatSync(dir).isDirectory());
      }
      assert.ok(lstatSync(path).isFile());
      const bytes=readFileSync(path);
      assert.equal(createHash('sha256').update(bytes).digest('hex'),digest);
      if (name.startsWith('vg-catalogue/')) clientBytes+=bytes.length;
      const output=join(tmp,name);
      mkdirSync(dirname(output),{recursive:true});
      writeFileSync(output,bytes,{flag:'wx'});
    }
    assert.equal(clientBytes,receipt.client.bytes);
    renameSync(tmp,destination);
    return {files:files.size,clientBytes};
  } finally {
    rmSync(tmp,{recursive:true,force:true});
  }
}
