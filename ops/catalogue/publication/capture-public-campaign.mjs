import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, sep } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import postgres from 'postgres';
import { readSupabaseHostMetrics } from '../../../scripts/lib/supabase-host-metrics.mjs';
import { assembleCampaignProjection, campaignWindowMs, openCampaignJournal, reopenCampaign, runCampaignPage,
  runSinglePagePilot, validateCampaign, validateSinglePagePilot, withCampaignLock } from './public-capture-campaign.mjs';
import { readCampaignProjectionPage } from './read-dirty-public-projection.mjs';
import { assertPilotMemory, readHostSample, runPacedRead } from './source-read-admission.mjs';

const [command, approvalPath, expectedDigest, journalArg, output] = process.argv.slice(2);
assert.ok(['single-page', 'window', 'watch', 'assemble', 'reconcile', 'materialize'].includes(command) && journalArg && /^[a-f0-9]{64}$/.test(expectedDigest ?? ''),
  'Usage: capture-public-campaign.mjs single-page|window|watch|reconcile|assemble|materialize approval.json approval-sha256 journal.enc [output]');
const bytes = readFileSync(approvalPath);
assert.equal(createHash('sha256').update(bytes).digest('hex'), expectedDigest, 'Review and pin the campaign approval bytes');
const approval = JSON.parse(bytes);
let journalPath = journalArg;
if (command === 'single-page') {
  validateSinglePagePilot(approval);
  assert.ok(isAbsolute(journalArg) && !output, 'Use the approved absolute journal path');
  journalPath = join(realpathSync(dirname(journalArg)), basename(journalArg));
  assert.equal(journalPath, approval.journal, 'Single-page approval binds the canonical journal');
} else validateCampaign(approval);
const key = Buffer.from(process.env.VERDICT_CATALOGUE_CAMPAIGN_KEY ?? '', 'base64');
const journal = openCampaignJournal(journalPath, key, expectedDigest);

async function assertLiveService(project) {
  const token = process.env.SUPABASE_ACCESS_TOKEN;
  assert.ok(token, 'Supply the scoped Management API logs credential');
  const now = Date.now();
  const params = new URLSearchParams({ iso_timestamp_start: new Date(now - 4 * 60_000).toISOString(),
    iso_timestamp_end: new Date(now).toISOString(), sql: `SELECT countIf(source='edge_logs') AS events,
      countIf(source='edge_logs' AND toInt32OrZero(log_attributes['response.status_code']) BETWEEN 500 AND 599) AS failures,
      countIf(source='postgres_logs' AND (positionCaseInsensitive(event_message,'statement timeout')>0
      OR positionCaseInsensitive(event_message,'lock timeout')>0)) AS timeouts FROM logs WHERE source IN ('edge_logs','postgres_logs')` });
  const response = await fetch(`https://api.supabase.com/v1/projects/${project}/analytics/endpoints/logs?${params}`,
    { redirect: 'error', signal: AbortSignal.timeout(5000), headers: { Authorization: `Bearer ${token}` } });
  assert.ok(response.ok, `Campaign service telemetry HTTP ${response.status}`);
  const row = (await response.json())?.result?.[0];
  assert.ok(Number(row?.events) > 0, 'Campaign service window has no observed gateway traffic');
  for (const counter of ['failures', 'timeouts']) {
    if (row?.[counter] === null || row?.[counter] === undefined || Number(row[counter]) !== 0) {
      const error = new Error(`Campaign service admission rejected ${counter}: ${row?.[counter]}`);
      Object.assign(error, { counter, measured: row?.[counter] ?? null, limit: 0 });
      throw error;
    }
  }
}

function restrictedConnection(project) {
  assert.equal(project, 'vjzsvnaswronkctazarn', 'Only the reviewed incumbent is permitted');
  const url = new URL(process.env.VERDICT_CATALOGUE_PROJECTION_DB_URL ?? '');
  const direct = url.hostname === `db.${project}.supabase.co` && url.username === 'catalogue_projection_capture';
  const pooler = url.hostname.endsWith('.pooler.supabase.com') && url.username === `catalogue_projection_capture.${project}`;
  assert.ok(['postgres:', 'postgresql:'].includes(url.protocol) && url.pathname === '/postgres' &&
    (!url.port || url.port === '5432') && !url.search && !url.hash && (direct || pooler), 'Use only the restricted source capture login');
  return url;
}

async function capture() {
  const rollbackBytes = readFileSync(process.env.VERDICT_CATALOGUE_ROLLBACK_RECEIPT ?? '');
  assert.equal(createHash('sha256').update(rollbackBytes).digest('hex'), approval.rollbackReceiptSha256,
    'The scoped rollback receipt differs from the reviewed campaign');
  const rollback = JSON.parse(rollbackBytes);
  assert.ok(rollback.projectRef === approval.binding.projectRef && rollback.authority === approval.binding.authority &&
    /^[a-f0-9]{64}$/.test(rollback.schemaEvidenceSha256 ?? '') && /^[a-f0-9]{64}$/.test(rollback.guardArtifactsSha256 ?? '') &&
    rollback.rollbackVerified === true, 'The campaign requires the scoped, tested rollback receipt');
  const project = approval.binding.projectRef;
  const url = restrictedConnection(project);
  const metricsKey = process.env.SUPABASE_METRICS_API_KEY;
  assert.ok(metricsKey, 'Supply the incumbent Metrics API credential');
  const sample = async () => {
    const metrics = await readSupabaseHostMetrics(metricsKey);
    if (command === 'single-page') assertPilotMemory(metrics);
    return readHostSample(metrics, performance.now());
  };
  const runRead = async (cursor, windowEndsAt) => {
    let measurement;
    const result = await runPacedRead({ sample,
      admit: async () => {
        await assertLiveService(project);
        if (command === 'single-page') {
          assert.ok(Date.now() - Date.parse(approval.studio.observedAt) <= 5 * 60_000, 'Pilot Studio observation expired before connection');
        }
        assert.ok(Date.now() + 90_000 < Math.min(windowEndsAt, Date.parse(approval.until)), 'Campaign window ended before connection');
      },
      read: async () => {
        const sql = postgres(url.href, { max: 1, connect_timeout: 5, idle_timeout: 3, fetch_types: false,
          ssl: { rejectUnauthorized: true }, connection: { application_name: 'verdict-catalogue-campaign' } });
        let timer;
        try {
          const transactionStarted = performance.now();
          const page = await Promise.race([readCampaignProjectionPage(sql, cursor), new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('Campaign page exceeded its five-second deadline')), 5000);
          })]);
          measurement = { transactionRoundTripMs: performance.now() - transactionStarted };
          return page;
        } finally {
          clearTimeout(timer);
          await sql.end({ timeout: 0 });
        }
      },
    });
    await assertLiveService(project);
    return { ...result, measurement };
  };
  if (command === 'single-page') {
    console.log(JSON.stringify(await runSinglePagePilot({ approval, journal, runRead })));
    return;
  }
  const until = Date.parse(approval.until);
  let windowEndsAt = Math.min(Date.now() + campaignWindowMs, until);
  for (;;) {
    const result = await runCampaignPage({ approval, journal, runRead, windowEndsAt });
    console.log(JSON.stringify(result));
    if (['awaiting-certification', 'halted', 'pilot-stopped', 'pilot-complete'].includes(result.outcome) || Date.now() + 6 * 60_000 >= until) return;
    if (command !== 'watch' && (result.outcome === 'outside-window' || result.resumeAt >= windowEndsAt)) return;
    const resume = Math.min(until, result.resumeAt ?? Math.max(windowEndsAt, Date.parse(approval.from)));
    await pause(Math.max(1000, resume - Date.now()));
    if (Date.now() + 6 * 60_000 >= windowEndsAt) {
      if (command !== 'watch') return;
      windowEndsAt = Math.min(Date.now() + campaignWindowMs, until);
    }
  }
}

await withCampaignLock(journalPath, async () => {
  if (command === 'materialize') {
    assert.ok(process.platform === 'linux' && output && !existsSync(output), 'Use a new file in the verified encrypted Linux mount');
    const parent = realpathSync(dirname(output));
    const mounts = readFileSync('/proc/self/mountinfo', 'utf8').split('\n').flatMap(line => {
      const [location, filesystem = ''] = line.split(' - ');
      const path = location.split(' ')[4];
      return path && (parent === path || parent.startsWith(path + sep)) ? [{ path, filesystem }] : [];
    }).sort((a, b) => b.path.length - a.path.length);
    assert.ok(mounts[0]?.filesystem.startsWith('fuse.gocryptfs '), 'Output is outside the encrypted gocryptfs filesystem');
    const candidate = assembleCampaignProjection(journal.load());
    writeFileSync(output, JSON.stringify(candidate), { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify({ projectionDigest: candidate.projectionDigest, sourceHead: candidate.sourceHead, publishable: false }));
    return;
  }
  if (command === 'reconcile') {
    assert.ok(Date.now() < Date.parse(approval.until), 'Campaign approval expired');
    reopenCampaign(journal);
  }
  if (command !== 'assemble') return capture();
  assert.ok(output && !existsSync(output), 'Supply a new encrypted projection path');
  const assembled = assembleCampaignProjection(journal.load());
  openCampaignJournal(output, key, assembled.projectionDigest).save(assembled);
  console.log(JSON.stringify({ projectionDigest: assembled.projectionDigest, sourceHead: assembled.sourceHead,
    before: assembled.projection.before, publishable: false }));
});
