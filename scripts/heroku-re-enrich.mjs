#!/usr/bin/env node

/**
 * VERDICT.GAMES — Scheduler: Re-enrich Stale Games
 *
 * Finds games whose enrichment data is older than 24 hours and
 * re-ingests them using the local pipeline (no Vercel API calls).
 *
 * Command: node scripts/heroku-re-enrich.mjs
 *
 * Required environment variables:
 *   DATABASE_URL or SUPABASE_DB_URL
 *   RAWG_API_KEY
 *   (optional) TWITCH_CLIENT_ID, TWITCH_CLIENT_SECRET for IGDB enrichment
 */

// Hosted schedulers inject environment variables.
// For local testing, load .env file.
try {
  const { readFileSync } = await import("fs");
  const env = readFileSync(".env", "utf8");
  for (const line of env.split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i === -1) continue;
    const key = t.slice(0, i).trim();
    if (!process.env[key]) process.env[key] = t.slice(i + 1).trim();
  }
} catch {
  // .env not found; use process environment variables.
}

import { startRun, finishRun, acquireLock, releaseLock, checkMinInterval } from './lib/scheduler-logger.mjs';
import { connectDb, closeDb } from './lib/db-connect.mjs';
import { metadataReport } from './lib/metadata-report.mjs';
import { rotateMetadata } from './lib/metadata-rotation.mjs';
import { reEnrichBatch, queryIgdbDirect } from './lib/ingest-pipeline.mjs';

import { admittedRotation, readMaintenanceBudget } from './lib/maintenance-provider-budget.mjs';
import { enrichmentOutcome } from './lib/enrichment-outcome.mjs';
import {checkRotationSource} from './lib/vercel-rotation-source.mjs';
import {maintenanceSource, verifyFullWrites} from './lib/catalogue-receipts.mjs';
const source=maintenanceSource(process.env,'re-enrich');
const LIMIT = admittedRotation ? admittedRotation.games : process.argv.includes("--limit")
  ? parseInt(process.argv[process.argv.indexOf("--limit") + 1])
  : 20;

const sql = connectDb("re-enrich");

const start = Date.now();
console.log("═══════════════════════════════════════════");
console.log("  VERDICT.GAMES — Re-enrich Stale Games (Local Pipeline)");
console.log(`  Limit: ${LIMIT} games per run`);
console.log(`  ${new Date().toISOString()}`);
console.log("═══════════════════════════════════════════\n");

// Skip if last successful run was less than 5 hours ago
const MIN_INTERVAL_HOURS = parseFloat(process.env.RE_ENRICH_INTERVAL_HOURS || "5");
const shouldRun = await checkMinInterval(sql, 're-enrich', MIN_INTERVAL_HOURS);
if (!shouldRun) { await closeDb(sql, 're-enrich'); process.exit(0); }

const locked = await acquireLock(sql, 're-enrich');
if (!locked) {
  console.warn('::warning::Enrichment lock busy. No refresh receipt created.');
  await closeDb(sql, 're-enrich');
  process.exit(0);
}
let run;

let rotation = null;
try {
  run = await startRun(sql, 're-enrich', { limit: LIMIT, ...source }, {strict:true});
  const excluded=await checkRotationSource(sql, admittedRotation);
  const data = await reEnrichBatch(sql, { limit: LIMIT, excluded });

  const fullReadback=admittedRotation?.fullOnly ? await verifyFullWrites(sql,data.fullWrites,data.coverage) : null;
  if (data.log?.length > 0) {
    console.log(`\n📋 Details:`);
    for (const entry of data.log) {
      console.log(`   ${entry}`);
    }
  }

  console.log(JSON.stringify({ selectedMetadataCoverage: data.coverage, catalogueBeforeRefresh: data.catalogue }));
  const mode = process.env.IGDB_METADATA_ROTATION;
  if (mode === 'compare' || mode === 'repair') {
    if (mode === 'repair' && process.env.CATALOGUE_SOURCE_MUTATION_GUARD !== '1') {
      throw Error('Metadata repairs require guarded catalogue writes');
    }
    rotation = await rotateMetadata(sql, queryIgdbDirect, { repair: mode === 'repair' });
    console.log(JSON.stringify({ rotation }));
  }

  const outcome = enrichmentOutcome(data, rotation, readMaintenanceBudget());
  const message = rotation?.unavailable ? 'Metadata provider unavailable or response invalid' :
    `Enrichment ${outcome}, ${data.failed} failed, ${data.coverage.locked} locked, ${data.budgetDeferred} budget deferrals`;
  console.log(outcome === 'success' ? message : (outcome === 'error' ? '::error::' : '::warning::') + message);
  console.log(`   Refreshed: ${data.refreshed}`);
  console.log(`   Failed: ${data.failed}`);
  console.log(`   Total processed: ${data.total}`);
  if (data.fastPathCount) console.log(`   Fast-path (recent): ${data.fastPathCount}`);

  const elapsed = ((Date.now() - start) / 1000).toFixed(1);
  console.log(`\n⏱ Time: ${elapsed}s`);

  await finishRun(sql, run.id, {
    strict:true,
    rows_scanned: data.total,
    outcome,
    error_message: outcome === 'error' ? message : null,
    rows_skipped: data.coverage.locked,
    rows_updated: data.refreshed,
    metadata: { ...(admittedRotation?.fullOnly ? { fullOnly:true, fullReadback, providerBudget:readMaintenanceBudget() } : {}), ...source, metadataReport:metadataReport(data.metadataReceipts), rotation, budgetDeferred:data.budgetDeferred, elapsed, failed: data.failed, limit: LIMIT, selectedMetadataCoverage: data.coverage, catalogueBeforeRefresh: data.catalogue },
  });
  // Finalize once before signalling a failed step. Never overwrite partial counts.
  if (outcome === 'error') process.exitCode = 1;
} catch (err) {
  console.error(`❌ Re-enrichment failed:`, err.message);
  try {
    if (run) await finishRun(sql, run.id, { error_message: err.message, metadata: { ...source, rotation } });
  } catch (logError) {
    console.error(`❌ Could not record re-enrichment failure: ${logError.message}`);
  }
  await releaseLock(sql, 're-enrich');
  await closeDb(sql, 're-enrich');
  process.exit(1);
}

await releaseLock(sql, 're-enrich');
await closeDb(sql, 're-enrich');
