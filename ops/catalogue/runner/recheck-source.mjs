import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import postgres from 'postgres';
import { anonymousRead, connectionOptions, restoreSource } from '../../../scripts/lib/catalogue-hosted-source.mjs';
import { checkPublicDocuments } from '../../../scripts/lib/public-document-pack.mjs';
import { verifyFreshness, verifyPair } from './freshness.mjs';

const env = process.env;
let sql;
try {
  const proof = JSON.parse(readFileSync('private-upload.json'));
  const { baseline, uploadCheck } = restoreSource(readFileSync('source.enc'), env.SOURCE_KEY);
  const { run, commit, generation, stamp, queries, bytes } = uploadCheck;
  assert.equal(run, env.GITHUB_RUN_ID);
  assert.equal(commit, env.GITHUB_SHA);
  assert.equal(stamp.started, baseline.started);
  assert.equal(proof.capturedAt, Math.floor(stamp.started / 1000));
  const inventory = baseline.rows.map(({ item: { id, slug } }) => ({ id, slug }));
  const { sourceProjectRef } = JSON.parse(env.PROJECT_CONFIG);
  const meter = { queries, bytes, limit: 1000000 };
  const paired = env.RETAINED_ORIGIN==='paired-v1' && env.SERVICE_RUN==='true' &&
    env.RETAINED_UPLOADED==='success' ? JSON.parse(readFileSync('retained-upload.json')) : null;
  const started = Date.now();
  const binding = { run, commit, generation, upload: proof.id, started };
  if (paired) {
    binding.retainedUpload=paired.id;
    verifyPair(proof,paired,{...binding,checked:started,queries,bytes});
  }
  verifyFreshness(proof, { ...binding, checked: started, queries, bytes });
  sql = postgres(connectionOptions(env.SOURCE_URL, sourceProjectRef, env.SOURCE_CA));
  await anonymousRead(sql, meter, tx => checkPublicDocuments(tx, { inventory, revision: baseline.revision }, stamp));
  const observation = verifyFreshness(proof, { ...binding, checked: Date.now(), projection: stamp.digest,
    queries: meter.queries, bytes: meter.bytes });
  writeFileSync('freshness.json', JSON.stringify(observation), { flag: 'wx', mode: 0o600 });
  console.log('Post-upload projection matched. Total statements', meter.queries, 'response bytes', meter.bytes);
} catch {
  console.error('Post-upload source freshness unverified. Activation refused.');
  process.exitCode = 1;
} finally {
  if (sql) await sql.end({ timeout: 2 });
}
