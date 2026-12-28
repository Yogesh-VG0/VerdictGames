import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import postgres from 'postgres';
import { anonymousRead, connectionOptions, inventoryFor, restoreSource, sealSource } from './lib/catalogue-hosted-source.mjs';
import { captureRenewal } from './lib/catalogue-renewal.mjs';
import { checkPublicDocuments } from './lib/public-document-pack.mjs';

const env = process.env;
const meter = { queries: 0, bytes: 0, limit: 1_000_000 };
let sql;
let phase = 'context';
try {
  if (env.GITHUB_REPOSITORY !== 'Yogesh-VG0/VerdictGames' || env.GITHUB_REF !== 'refs/heads/main' ||
      !/^[0-9a-f]{40}$/.test(env.GITHUB_SHA) || !/^[a-f0-9]{64}$/.test(env.SOURCE_KEY)) throw Error();
  const initial = env.BOOTSTRAP === 'true';
  if (initial && (env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || env.GITHUB_ACTOR_ID !== '175027490' ||
      env.GITHUB_RUN_ATTEMPT !== '1')) throw Error();
  phase = 'checkpoint';
  const prior = existsSync('previous.enc') ? restoreSource(readFileSync('previous.enc'), env.SOURCE_KEY) : null;
  if (initial === !!prior) throw Error();
  if (initial) meter.limit = 39_000_000;
  phase = 'source-binding';
  const { sourceProjectRef } = JSON.parse(env.PROJECT_CONFIG);
  sql = postgres(connectionOptions(env.SOURCE_URL, sourceProjectRef, env.SOURCE_CA));
  const renderer = createHash('sha256').update(env.GITHUB_SHA).digest('hex');
  phase = 'anonymous-source';
  const plan = await anonymousRead(sql, meter, async tx => {
    phase = 'membership';
    const inventory = await inventoryFor(tx, prior?.baseline);
    phase = 'capture';
    return captureRenewal(tx, { inventory, renderer, baseline: prior?.baseline, pinnedDigest: prior?.pinnedDigest });
  });
  phase = 'freshness';
  await anonymousRead(sql, meter, tx => checkPublicDocuments(tx, plan.scope, plan.stamp));
  phase = 'persistence';
  const bytes = sealSource({ baseline: plan.baseline, pinnedDigest: plan.baselineDigest }, env.SOURCE_KEY);
  const saved = restoreSource(bytes, env.SOURCE_KEY);
  if (saved.pinnedDigest !== plan.baselineDigest) throw Error();
  writeFileSync('source.enc', bytes, { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ status: 'verified-source-only', activation: false,
    capturedAt: plan.capturedAt, games: plan.games.length, developers: Object.keys(plan.members).length,
    reused: plan.reused, readBytes: meter.bytes, queries: meter.queries, encryptedBytes: bytes.length }));
} catch (error) {
  const code = /^(?:[0-9A-Z]{5}|ECONNREFUSED|ENETUNREACH|CONNECT_TIMEOUT|ENOTFOUND|SELF_SIGNED_CERT_IN_CHAIN)$/.test(error?.code)
    ? error.code : 'refused';
  console.error('Source check stopped', phase, code, meter.queries, meter.bytes);
  process.exitCode = 1;
} finally {
  if (sql) await sql.end({ timeout: 2 });
}
