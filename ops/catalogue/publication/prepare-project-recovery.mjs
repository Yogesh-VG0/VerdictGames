import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  constants, copyFileSync, createReadStream, lstatSync, mkdtempSync, readFileSync,
  readdirSync, realpathSync, rmdirSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const projectRefs = {
  'verdict-games': 'vjzsvnaswronkctazarn',
  expensevision: 'hlcjdtlyiakzmfpgoivg',
};
const manifestName = 'recovery-manifest.json';
const required = [
  'capture.json', 'postgres/roles.sql', 'postgres/schema.sql', 'postgres/data.sql',
  'postgres/migrations.sql', 'postgres/managed-overrides.sql',
  'storage/index.json', 'config/settings.json', 'config/vault.json', 'maintenance/state.json',
];

async function hashFile(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function inventory(root, directory = '') {
  const result = [];
  for (const name of readdirSync(join(root, directory)).sort()) {
    const path = directory ? `${directory}/${name}` : name;
    const status = lstatSync(join(root, path));
    assert.equal(status.isSymbolicLink(), false, 'Recovery input must not contain links');
    if (status.isDirectory()) result.push(...await inventory(root, path));
    else {
      assert.ok(status.isFile(), 'Recovery input must contain only regular files');
      if (path !== manifestName) result.push({ path, bytes: status.size, sha256: await hashFile(join(root, path)) });
    }
  }
  return result;
}

const loadJson = (root, name) => JSON.parse(readFileSync(join(root, name), 'utf8'));

export async function buildRecoveryManifest(root, project) {
  const ref = projectRefs[project];
  assert.ok(Object.hasOwn(projectRefs, project), 'Choose verdict-games or expensevision');
  const files = await inventory(root);
  const byPath = new Map(files.map(file => [file.path, file]));
  for (const name of required) assert.ok(byPath.get(name)?.bytes > 0, `Missing or empty ${name}`);

  const capture = loadJson(root, 'capture.json');
  assert.ok(capture.projectRef === ref && Number.isFinite(Date.parse(capture.cutoff))
    && typeof capture.evidenceId === 'string' && capture.evidenceId.trim()
    && ['approved-write-fence', 'provider-recovery-point'].includes(capture.method),
  'Specify the project, consistent cutoff and approved capture evidence');
  const storage = loadJson(root, 'storage/index.json');
  assert.ok(storage.cutoff === capture.cutoff && Array.isArray(storage.buckets) && Array.isArray(storage.objects),
    'Storage inventory must cover the same recovery point');
  const buckets = new Set(storage.buckets.map(bucket => bucket.id));
  assert.ok(buckets.size === storage.buckets.length && [...buckets].every(id => typeof id === 'string' && id.length),
    'Storage bucket identities must be unique');
  const objectKeys = new Set();
  const referenced = new Set();
  for (const object of storage.objects) {
    assert.ok(buckets.has(object.bucket) && typeof object.key === 'string' && object.key.length
      && Object.hasOwn(object, 'ownerId') && Object.hasOwn(object, 'metadata'), 'Incomplete Storage object metadata');
    const key = JSON.stringify([object.bucket, object.key]);
    assert.equal(objectKeys.has(key), false, 'Duplicate Storage object identity');
    objectKeys.add(key);
    const file = byPath.get(object.path);
    assert.ok(/^[a-f0-9]{64}$/.test(object.sha256) && object.path === `storage/blobs/${object.sha256}` && file?.bytes === object.bytes
      && file?.sha256 === object.sha256, 'Storage object bytes do not match the recorded digest');
    referenced.add(object.path);
  }
  assert.ok(files.filter(file => file.path.startsWith('storage/blobs/')).every(file => referenced.has(file.path)),
    'Storage bytes exist outside the authoritative object inventory');

  const settings = loadJson(root, 'config/settings.json');
  for (const name of ['auth', 'api', 'database', 'realtime', 'storage', 'functions', 'integrations']) {
    assert.ok(settings[name] && typeof settings[name] === 'object', `Record the ${name} settings or explicit disabled state`);
  }
  const vault = loadJson(root, 'config/vault.json');
  assert.ok(vault.state === 'unused' || (vault.state === 'escrowed' && typeof vault.ownerRecoveryReference === 'string'
    && vault.ownerRecoveryReference.trim()), 'Record Vault coverage and any separately escrowed recovery dependency');
  const maintenance = loadJson(root, 'maintenance/state.json');
  assert.ok(maintenance.cutoff === capture.cutoff && Array.isArray(maintenance.schedulers),
    'Record scheduler ownership, cursors and receipts at the recovery point');
  return { version: 1, projectRef: ref, cutoff: capture.cutoff, objectCount: objectKeys.size, files };
}

async function main() {
  const [command, project, directory, destination] = process.argv.slice(2);
  if (command === 'verify-offsite') {
    const [, archive, expected] = process.argv.slice(2);
    assert.ok(archive && /^[a-f0-9]{64}$/.test(expected ?? ''), 'Supply downloaded archive and independently recorded SHA-256');
    assert.equal(await hashFile(archive) === expected, true, 'Downloaded encrypted archive checksum does not match');
    const result = spawnSync('7z', ['t', '-bd', '--', resolve(archive)], { stdio: 'inherit' });
    assert.equal(result.status, 0, 'Offsite archive could not be decrypted and verified');
    console.log('Offsite checksum and decryption passed. Verify restored data separately.');
    return;
  }
  assert.ok(directory && ['manifest', 'verify', 'seal'].includes(command),
    'Usage: prepare-project-recovery.mjs manifest|verify|seal verdict-games|expensevision staging-directory [new-encrypted-archive.7z] | verify-offsite archive sha256');
  const root = realpathSync(directory);
  const manifest = await buildRecoveryManifest(root, project);
  const bytes = JSON.stringify(manifest, null, 2) + '\n';
  if (command === 'manifest') {
    writeFileSync(join(root, manifestName), bytes, { flag: 'wx', mode: 0o600 });
  } else {
    assert.equal(readFileSync(join(root, manifestName), 'utf8') === bytes, true, 'Recovery manifest or staged bytes changed');
  }
  if (command === 'seal') {
    assert.ok(destination?.endsWith('.7z'), 'Supply a new encrypted .7z archive path outside staging');
    const outputDir = realpathSync(dirname(resolve(destination)));
    const fromStage = relative(root, outputDir);
    assert.ok(fromStage === '..' || fromStage.startsWith('..\\') || fromStage.startsWith('../') || isAbsolute(fromStage),
      'Encrypted archive output must be outside staging');
    const output = join(outputDir, basename(destination));
    const temporaryDir = mkdtempSync(join(outputDir, '.recovery-'));
    const temporary = join(temporaryDir, 'package.7z');
    try {
      const run = args => {
        const result = spawnSync('7z', args, { cwd: root, stdio: 'inherit' });
        assert.equal(result.status, 0, '7-Zip failed. No new verified archive was published');
      };
      console.log('Enter the recovery passphrase at the 7-Zip prompt. Keep it in the approved separate escrow.');
      run(['a', '-t7z', '-mhe=on', '-p', '-bd', '--', temporary, '.']);
      run(['t', '-bd', '--', temporary]);
      assert.equal(JSON.stringify(await buildRecoveryManifest(root, project), null, 2) + '\n' === bytes, true,
        'Staged files changed during encryption');
      const hash = await hashFile(temporary);
      copyFileSync(temporary, output, constants.COPYFILE_EXCL);
      assert.equal(await hashFile(output), hash, 'Encrypted archive copy checksum changed');
      console.log(JSON.stringify({ archiveSha256: hash, status: 'verify-private-offsite-restore-next' }));
    } finally {
      try { unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      rmdirSync(temporaryDir);
    }
  }
  console.log(JSON.stringify({ project, files: manifest.files.length, objects: manifest.objectCount, cutoff: manifest.cutoff }));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await main().catch(error => {
    console.error(error.code === 'ERR_ASSERTION' ? error.message : `Recovery preparation stopped (${error.code ?? error.name})`);
    process.exitCode = 1;
  });
}
