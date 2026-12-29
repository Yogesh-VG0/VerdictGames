import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {existsSync,mkdtempSync,mkdirSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {stageRetainedAssets} from './catalogue-retained.mjs';

const hash=b=>createHash('sha256').update(b).digest('hex');
test('retain only two verified packs and their current and previous browser graphs',t=>{
  const dir=mkdtempSync(join(tmpdir(),'vg-retained-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const root=join(dir,'assets'),out=join(dir,'out'),prefix='vg-catalogue/_next/static/chunks';
  mkdirSync(join(root,prefix),{recursive:true});
  const packs=['game','studio','unrelated'].map(value=>{
    const sha=hash(value);
    writeFileSync(join(root,sha+'.bin'),value);
    return sha;
  });
  const graphs=['a','b'].map(name=>{
    writeFileSync(join(root,prefix,name+'.js'),name);
    const manifest=Buffer.from(JSON.stringify([['chunks/'+name+'.js',hash(name)]]));
    return {manifest,sha256:hash(manifest)};
  });
  const receipt={active:false,client:{files:2,bytes:2,current:graphs[0].sha256,previous:graphs[1].sha256}};
  const stage=(pair=packs.slice(0,2),versions=graphs)=>stageRetainedAssets(root,out,pair,versions,receipt);
  for(const pair of [packs,[packs[0],packs[0]],['../other',packs[1]],[packs[0],hash('missing')]])
    assert.throws(()=>stage(pair));
  assert.throws(()=>stage(undefined,[graphs[1],graphs[0]]));
  writeFileSync(join(root,prefix,'a.js'),'tampered');
  assert.throws(()=>stage());
  assert.equal(existsSync(out),false);
  writeFileSync(join(root,prefix,'a.js'),'a');
  const all=(inventory,files=3)=>stageRetainedAssets(root,join(dir,'full'),packs.slice(0,2),
    graphs,{...receipt,worker:{files}},inventory);
  assert.throws(()=>all(packs.slice(0,2)));
  assert.throws(()=>all([packs[0],packs[1],packs[1]]));
  assert.throws(()=>all([packs[0],packs[2]],2));
  writeFileSync(join(root,packs[2]+'.bin'),'tampered');
  assert.throws(()=>all(packs));
  writeFileSync(join(root,packs[2]+'.bin'),'unrelated');
  assert.deepEqual(all(packs),{files:5,clientBytes:2});
  assert.deepEqual(stage(),{files:4,clientBytes:2});
  assert.equal(existsSync(join(out,packs[2]+'.bin')),false);
  assert.deepEqual(readdirSync(join(out,prefix)).sort(),['a.js','b.js']);
  assert.throws(()=>stage());
});
