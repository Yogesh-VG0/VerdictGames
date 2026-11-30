import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { link, open, readFile, realpath, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { readSupabaseHostMetrics } from '../../../scripts/lib/supabase-host-metrics.mjs';
import { createPacedHostObserver, hostPollMs, measureReadInterval, readHostSample } from './source-read-admission.mjs';

const maxBytes = 96 * 2 ** 20;
const maxMillis = 90_000;
const sourceProject = 'vjzsvnaswronkctazarn';

export function assertBackupInterval(interval) {
  const ceilings = { swapIn: 100, swapOut: 85, faults: 100, ioWait: 4, readMiB: 6, writeMiB: 1.5 };
  assert.ok(Object.entries(ceilings).every(([key, ceiling]) => Number.isFinite(interval[key]) &&
    interval[key] >= 0 && interval[key] <= ceiling), 'Recovery export host budget exceeded');
}

/** pg_dump takes one consistent database snapshot. Roles, off-database storage and configuration are separate. */
export async function captureDatabaseArchive({ executable, env, directory, verifyInterval,
  timeout = maxMillis, limit = maxBytes, monitorEvery = 30_000 }) {
  const target = join(directory, 'database.pgcustom');
  const partial = join(directory, 'database.pgcustom.partial');
  // A newly owned directory and exclusive file prevent replacing another recovery point.
  const file = await open(partial, 'wx', 0o600);
  let bytes = 0;
  const sha = createHash('sha256');
  const cancel = new AbortController();
  let timedOut = false;
  let timer;
  let child;
  let exited;
  let streaming;
  try {
    child = spawn(executable, ['--format=custom', '--lock-wait-timeout=250ms', '--no-password'], {
      env, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    });
    exited = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', code => code === 0 ? resolve() : reject(new Error('pg_dump failed or was cancelled')));
    });
    streaming = (async () => {
      for await (const chunk of child.stdout) {
        bytes += chunk.length;
        assert.ok(bytes <= limit, 'Recovery export exceeded its byte budget');
        sha.update(chunk);
        await file.writeFile(chunk);
      }
    })();
    timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeout);
    const monitor = async () => {
      while (!cancel.signal.aborted) {
        try { await delay(monitorEvery, undefined, { signal: cancel.signal }); }
        catch (error) { if (error.name === 'AbortError') return; throw error; }
        await verifyInterval();
      }
    };
    const watching = monitor();
    await Promise.race([Promise.all([exited, streaming]), watching]);
    clearTimeout(timer);
    cancel.abort();
    await watching;
    await verifyInterval(true);
    assert.ok(!timedOut && bytes > 5, 'Recovery export was incomplete');
    await file.sync();
    await file.close();
    await link(partial, target);
    await unlink(partial);
    return { bytes, sha256: sha.digest('hex') };
  } catch (error) {
    cancel.abort();
    child?.kill('SIGKILL');
    await Promise.allSettled([exited, streaming]);
    await file.close();
    await unlink(partial);
    if (timedOut) throw new Error('Recovery export exceeded its wall-clock budget');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const [approvalPath, digest, privatePath] = process.argv.slice(2);
  assert.ok(approvalPath && /^[a-f0-9]{64}$/.test(digest ?? '') && privatePath,
    'Usage: capture-recovery-database.mjs private-approval.json reviewed-sha256 encrypted-private-stage');
  const bytes = await readFile(approvalPath);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), digest, 'Backup approval changed after review');
  const approval = JSON.parse(bytes);
  const paced = approval.operation === 'database-snapshot-paced-v2';
  const directory = await realpath(privatePath);
  const { PGHOST, PGUSER, PGPASSFILE, PGSSLROOTCERT, VERDICT_PG_DUMP, SUPABASE_METRICS_API_KEY } = process.env;
  assert.ok(typeof PGHOST === 'string' && (PGHOST === `db.${sourceProject}.supabase.co` ||
    (PGHOST.endsWith('.pooler.supabase.com') && PGUSER === `postgres.${sourceProject}`)) &&
    (PGUSER === 'postgres' || PGUSER === `postgres.${sourceProject}`) &&
    [PGPASSFILE, PGSSLROOTCERT, VERDICT_PG_DUMP].every(value => typeof value === 'string' && isAbsolute(value)),
  'Use the incumbent direct or session endpoint and private libpq credential and CA files');
  const assertApproval = () => {
    const now = Date.now();
    const start = Date.parse(approval.start);
    const expires = Date.parse(approval.expires);
    const observed = Date.parse(approval.observedAt);
    const authorizedScope = paced || approval.operation === 'database-snapshot-v1' ||
      (approval.operation === 'full-database-recovery-v1' && approval.fenced === true);
    assert.ok(authorizedScope && approval.sourceProject === sourceProject &&
      approval.directory === directory && approval.gateway5xx === 0 &&
      approval.statementTimeouts === 0 && approval.lockTimeouts === 0 && observed <= now && observed >= now - 5 * 60_000 &&
      start <= now && expires >= now + maxMillis + (paced ? 90_000 : 40_000) && expires - start <= 15 * 60_000,
    'A current owner-approved export window, matching capture scope and clean service evidence are required');
  };
  assertApproval();
  const sample = async () => readHostSample(await readSupabaseHostMetrics(SUPABASE_METRICS_API_KEY), performance.now());
  const initial = await sample();
  let verifyInterval;
  if (paced) {
    const observer = createPacedHostObserver({ initial, sample, validate: assertBackupInterval });
    await observer.awaitRefresh(); // Establish when the producer actually changes its published counters.
    await observer.awaitRefresh();
    await observer.awaitRefresh();
    verifyInterval = async final => {
      await observer.observe();
      if (final) await observer.awaitRefresh();
    };
  } else {
    let previous = initial;
    verifyInterval = async final => {
      if (final) await delay(Math.max(0, 30_000 - (performance.now() - previous.at)));
      const next = await sample();
      assertBackupInterval(measureReadInterval(previous, next));
      previous = next;
    };
    for (let interval = 0; interval < 2; interval++) {
      await delay(30_000);
      await verifyInterval();
    }
  }
  assertApproval();
  // One attempt in the newly prepared encrypted staging directory.
  const attempt = await open(join(directory, 'database.attempt'), 'wx', 0o600);
  await attempt.close();
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(PATH|SYSTEMROOT|SYSTEMDRIVE|WINDIR|TEMP|TMP|TMPDIR|LANG|LC_[A-Z_]+)$/i.test(name)));
  Object.assign(env, { PGHOST, PGPORT: '5432', PGDATABASE: 'postgres', PGUSER, PGPASSFILE,
    PGSSLROOTCERT, PGSSLMODE: 'verify-full', PGCONNECT_TIMEOUT: '5', PGAPPNAME: 'verdict-recovery-export',
    PGOPTIONS: '-c default_transaction_read_only=on -c client_connection_check_interval=1000' });
  console.log(JSON.stringify({ scope: 'single PostgreSQL database snapshot',
    ...await captureDatabaseArchive({ executable: VERDICT_PG_DUMP, env, directory, verifyInterval,
      monitorEvery: paced ? hostPollMs : 30_000 }) }));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();
