import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const sourceFile = file => new URL(file, import.meta.url);
const manifestName = 'destination-install.json';
const steps = {
  sitemap: '01-sitemap.sql',
  'newest-index': '02-newest-index.sql',
  'newest-rpc': '03-newest-rpc.sql',
  'newest-verify': '04-newest-verify.sql',
  'dirty-capture': '05-dirty-capture.sql',
  'mutation-guard': '06-mutation-guard.sql',
};

function stage(checkout, commit, directory) {
  assert.match(commit ?? '', /^[a-f0-9]{40}$/, 'Use the exact reviewed application commit');
  assert.ok(directory, 'Supply a new private output directory');
  const gitFile = path => execFileSync('git', ['-C', checkout, 'show', `${commit}:${path}`], { maxBuffer: 1_048_576 });
  const capture = gitFile('supabase/migrations/20261128201800_capture_catalogue_publication.sql');
  const index = gitFile('supabase/operations/index-newest-browse.sql');
  const rpc = gitFile('supabase/migrations/20261128182700_add_indexed_newest_browse.sql');
  const other = {
    'newest-verify': readFileSync(sourceFile('verify-newest-production.sql')),
    'dirty-capture': readFileSync(sourceFile('catalogue-dirty-capture.sql')),
    'mutation-guard': readFileSync(sourceFile('../transactions/guarded-source-mutations.sql')),
  };
  mkdirSync(directory, { mode: 0o700 });
  const captureFile = join(directory, 'reviewed-capture-source.sql');
  writeFileSync(captureFile, capture, { flag: 'wx' });
  execFileSync(process.execPath, [fileURLToPath(sourceFile('prepare-sitemap-source-install.mjs')),
    captureFile, join(directory, steps.sitemap)], { stdio: ['ignore', 'ignore', 'pipe'] });
  for (const [stageName, bytes] of Object.entries({ 'newest-index': index, 'newest-rpc': rpc, ...other })) {
    writeFileSync(join(directory, steps[stageName]), bytes, { flag: 'wx' });
  }
  const files = Object.fromEntries(Object.entries(steps).map(([stageName, file]) => [stageName, {
    file, sha256: sha256(readFileSync(join(directory, file))),
  }]));
  writeFileSync(join(directory, manifestName), JSON.stringify({ version: 1, commit, files }, null, 2) + '\n', { flag: 'wx' });
  console.log('Prepared six local stages. Restore a disposable Supabase-compatible database before applying SQL.');
}

function runLocal(directory, stageName, database, port, slugsJson) {
  assert.ok(Object.hasOwn(steps, stageName), 'Choose a named installation or verification stage');
  assert.match(database ?? '', /^verdict_rehearsal_[a-f0-9]{8,32}$/, 'Use a dedicated loopback rehearsal database');
  assert.match(port ?? '', /^\d{4,5}$/);
  assert.ok(Number(port) <= 65535);
  const manifest = JSON.parse(readFileSync(join(directory, manifestName), 'utf8'));
  assert.ok(manifest.version === 1 && /^[a-f0-9]{40}$/.test(manifest.commit), 'Invalid installation manifest');
  const input = readFileSync(join(directory, steps[stageName]));
  assert.ok(manifest.files[stageName]?.file === steps[stageName] && manifest.files[stageName].sha256 === sha256(input),
    'Installation package changed after staging');

  // Remove connection overrides. No production URL or credentials are accepted.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^PG/i.test(key)));
  if (process.env.VERDICT_REHEARSAL_PGPASS_FILE) env.PGPASSFILE = process.env.VERDICT_REHEARSAL_PGPASS_FILE;
  env.PGCONNECT_TIMEOUT = '4';
  const args = ['-X', '-w', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', port, '-U', 'postgres', '-d', database];
  if (stageName === 'newest-verify') {
    const slugs = JSON.parse(readFileSync(slugsJson, 'utf8'));
    assert.ok(Array.isArray(slugs) && slugs.length > 0 && slugs.length <= 64
      && slugs.every(slug => typeof slug === 'string' && /^[a-z0-9-]+$/.test(slug)), 'Supply verified Newest slugs as a JSON array');
    args.push('-v', `reviewed_slugs={${slugs.join(',')}}`);
  }
  const psql = process.env.VERDICT_REHEARSAL_PSQL ?? 'psql';
  const result = spawnSync(psql, args, { input, env, encoding: 'utf8', timeout: 90_000 });
  assert.equal(result.status, 0, `Local ${stageName} failed. Review the isolated database before retrying. ${result.stderr?.slice(-1800) ?? ''}`);
  if (stageName === 'newest-verify') assert.match(result.stdout, /ordered_parity=t/, 'Newest parity receipt is missing');
  console.log(`Passed local ${stageName}. Production admission remains separate.`);
}

const [mode, a, b, c, d, e] = process.argv.slice(2);
if (mode === 'stage') stage(a, b, c);
else if (mode === 'run-local') runLocal(a, b, c, d, e);
else throw new Error('Usage: stage application-dir full-commit new-directory | run-local package-dir stage database port [reviewed-slugs.json]');
