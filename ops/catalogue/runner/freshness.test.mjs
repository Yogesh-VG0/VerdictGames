import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyFreshness } from './freshness.mjs';

const proof = { run: '1', commit: 'a'.repeat(40), id: 'remote', generation: 'd'.repeat(64),
  status: 'verified-private-upload', active: false, verifiedAt: 1000, expires: 21600000 };
const record = { run: proof.run, commit: proof.commit, generation: proof.generation,
  upload: proof.id, started: 1100, checked: 2000, queries: 78, bytes: 13500 };

test('post-upload observation must cover this run, revision, generation and immutable upload', () => {
  assert.equal(verifyFreshness(proof, record, 3000), record);
  for (const key of ['run','commit','generation','upload'])
    assert.throws(() => verifyFreshness(proof, { ...record, [key]: 'other' }, 3000));
  for (const change of [{ active: true }, { expires: 10803000 }, { verifiedAt: 1101 }, { status: 'pending' }])
    assert.throws(() => verifyFreshness({ ...proof, ...change }, record, 3000));
});

test('a delayed activation or exceeded cumulative budget invalidates the observation', () => {
  assert.throws(() => verifyFreshness(proof, record, 121100));
  for (const change of [{ started: 999 }, { checked: 1099 }, { checked: 3001 },
    { queries: 96 }, { bytes: 1000001 }, { bytes: NaN }, { queries: null }])
    assert.throws(() => verifyFreshness(proof, { ...record, ...change }, 3000));
});
test('a separately verified origin can share only a later observation of identical modules',async()=>{
  const {verifyPair}=await import('./freshness.mjs');
  const qa={...proof,wrapper:'e'.repeat(64),catalogue:'f'.repeat(64),current:'a'.repeat(64),
    previous:null,capturedAt:0,files:12000,closedVersion:'683e0161-ae45-4c1c-a01d-d1a633ac833b'};
  const copy={...qa,id:'b'.repeat(36),files:93,closedVersion:'654ab290-0bd9-4e09-a088-950b1b247ee2'};
  const binding={...record,retainedUpload:copy.id};
  assert.equal(verifyPair(qa,copy,binding,3000).upload,copy.id);
  assert.equal(binding.upload,qa.id);
  for(const change of [{active:true},{id:qa.id},{files:2},{files:12001},{verifiedAt:record.started+1},
      {capturedAt:1},{current:'c'.repeat(64)},{previous:copy.current},{wrapper:qa.catalogue},
      {closedVersion:qa.closedVersion},{commit:'other'},{generation:'other'}])
    assert.throws(()=>verifyPair(qa,{...copy,...change},binding,3000));
  assert.throws(()=>verifyPair(qa,copy,record,3000));
  assert.throws(()=>verifyPair(qa,copy,binding,record.started+120000));
});
