import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import postgres from 'postgres';
import { reviewedHostIsReady } from '../../../scripts/check-maintenance-pressure.mjs';
import { checkLivePaging, readSupabaseHostMetrics } from '../../../scripts/lib/supabase-host-metrics.mjs';
import { readInitialPublicProjectionPage, validSourceBinding } from './read-dirty-public-projection.mjs';
import { migrationDigest } from './reconcile-current-data.mjs';
import { assertReadPilotApproval, pilotPageLimit, readHostSample, runReadPilot } from './source-read-admission.mjs';

const [operation, anchorPath, expectedAnchorSha, journalPath, output, approvalSha] = process.argv.slice(2);
assert.ok(journalPath && (operation === 'capture' || (operation === 'assemble' && output) ||
  (operation === 'pilot' && output && /^[a-f0-9]{64}$/.test(approvalSha ?? ''))),
  'Usage: capture|assemble|pilot anchor.json reviewed-anchor-sha256 private-journal.json [new-pages.json | approval.json reviewed-approval-sha256]');
assert.match(expectedAnchorSha ?? '', /^[a-f0-9]{64}$/);
const anchorBytes = readFileSync(anchorPath);
assert.equal(createHash('sha256').update(anchorBytes).digest('hex'), expectedAnchorSha, 'Source anchor changed after review');
const anchor = JSON.parse(anchorBytes);
const binding = { projectRef: anchor.sourceProject, authority: anchor.authority };
assert.ok(validSourceBinding(binding) && /^[1-9]\d{0,19}$/.test(anchor.before ?? ''), 'Invalid source authority or cutoff');

function loadPages() {
  let loaded;
  try { loaded = readFileSync(journalPath, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const { body, sha256 } = JSON.parse(loaded);
  assert.ok(body?.anchorSha256 === expectedAnchorSha && Array.isArray(body.pages)
    && migrationDigest(body) === sha256, 'Journal is corrupt or belongs to another source anchor');
  return body.pages;
}

function storePages(pages) {
  const body = { anchorSha256: expectedAnchorSha, pages };
  const tmp = `${journalPath}.${randomUUID()}.tmp`;
  const file = openSync(tmp, 'wx', 0o600);
  try {
    writeFileSync(file, JSON.stringify({ body, sha256: migrationDigest(body) }));
    fsyncSync(file);
  } finally { closeSync(file); }
  renameSync(tmp, journalPath);
}

function sourceConnection() {
  assert.equal(binding.projectRef, 'vjzsvnaswronkctazarn', 'Use the authorized incumbent source for this command');
  let connection;
  try { connection = new URL(process.env.VERDICT_CATALOGUE_PROJECTION_DB_URL ?? ''); }
  catch { throw new Error('Configure the restricted projection connection in the process environment'); }
  const login = decodeURIComponent(connection.username).split('.')[0];
  assert.ok(['postgres:', 'postgresql:'].includes(connection.protocol) && connection.pathname === '/postgres'
    && (!connection.port || connection.port === '5432') && !connection.search && !connection.hash
    && !['postgres', 'anon', 'authenticated', 'service_role', 'supabase_admin'].includes(login) && login.length > 0
    && (connection.hostname === `db.${binding.projectRef}.supabase.co`
      || connection.hostname.endsWith('.pooler.supabase.com') && connection.username.endsWith(`.${binding.projectRef}`)),
  'Use the restricted projection login and the approved project endpoint');
  return connection;
}

async function readPage(connection, after, pilot) {
  const sql = postgres(connection.href, { max: 1, connect_timeout: 5, idle_timeout: 3, fetch_types: false,
    ssl: { rejectUnauthorized: true }, connection: { application_name: 'verdict-catalogue-projection' } });
  let timer;
  try {
    const work = readInitialPublicProjectionPage(sql, { before: anchor.before, after,
      sourceBinding: binding, pilot, limit: pilot ? pilotPageLimit : 100 });
    const page = await Promise.race([work, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Initial projection page exceeded its client deadline')), 5000);
    })]);
    assert.ok(page && Buffer.byteLength(JSON.stringify(page)) <= 2_000_000, 'Current source fence changed or page exceeded its budget');
    return page;
  } finally {
    clearTimeout(timer);
    await sql.end({ timeout: 0 });
  }
}

async function capture(pages) {
  const connection = sourceConnection();
  const after = pages.at(-1)?.cursor ?? null;
  const metricsKey = process.env.SUPABASE_METRICS_API_KEY;
  let page;
  let telemetry;
  if (operation === 'pilot') {
    const bytes = readFileSync(output);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), approvalSha, 'Read-pilot approval changed after review');
    const approval = JSON.parse(bytes);
    const expected = { sourceProject: binding.projectRef, anchorSha256: expectedAnchorSha, after, pageNumber: pages.length + 1 };
    assertReadPilotApproval(approval, expected);
    ({ page, telemetry } = await runReadPilot({
      sample: async () => readHostSample(await readSupabaseHostMetrics(metricsKey), performance.now()),
      admit: () => {
        assertReadPilotApproval(approval, expected);
        writeFileSync(`${output}.${approvalSha}.spent`, '', { flag: 'wx', mode: 0o600 });
      },
      read: () => readPage(connection, after, true),
    }));
  } else {
    assert.ok(reviewedHostIsReady(process.env.CATALOGUE_HOST_PRESSURE_RECEIPT), 'A current reviewed pressure receipt is required');
    assert.equal(await checkLivePaging(metricsKey), true, 'Live source paging gate failed');
    page = await readPage(connection, after, false);
  }
  storePages([...pages, page]);
  console.log(JSON.stringify({ pages: pages.length + 1, complete: page.complete, before: page.before, telemetry }));
}

if (operation === 'assemble') {
  const pages = loadPages();
  assert.ok(pages.at(-1)?.complete, 'Finish the reviewed source walk before assembling');
  writeFileSync(output, JSON.stringify(pages), { flag: 'wx', mode: 0o600 });
} else {
  const lock = journalPath + '.lock';
  const handle = openSync(lock, 'wx', 0o600);
  try {
    const pages = loadPages();
    if (pages.at(-1)?.complete) console.log(JSON.stringify({ pages: pages.length, complete: true }));
    else await capture(pages);
  } finally {
    closeSync(handle);
    unlinkSync(lock);
  }
}
