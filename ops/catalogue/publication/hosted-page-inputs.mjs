import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function detachedRender(input) {
  const child = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('../renderer/run.mjs', import.meta.url))],
    {
      input: JSON.stringify(input),
      timeout: 120000,
      maxBuffer: 32 * 1024 * 1024,
      env: {
        PATH: process.env.PATH,
        TZ: 'UTC',
        ...(process.platform === 'win32'
          ? { SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP }
          : {}),
      },
      stdio: ['pipe', 'ignore', 'ignore', 'pipe'],
      windowsHide: true,
    },
  );
  assert.ok(!child.error && child.status === 0, 'Detached rendering failed');
  const result = JSON.parse(child.output[3]);
  const { application, successor, recovery, files } = result;
  const used = new Set();
  function verify(packet, generation) {
    const { manifest, pin } = packet;
    assert.ok(sha(JSON.stringify(manifest)) === pin && manifest.generation === generation);
    for (const page of manifest.pages) {
      const bytes = Buffer.from(files[page.hash], 'base64');
      assert.ok(bytes.length === page.size && sha(bytes) === page.hash);
      used.add(page.hash);
    }
  }
  verify(application, input.buildId);
  for (const [series, generation] of [
    [successor, input.release.generation],
    [recovery, input.candidate.servingRollback.release.generation],
  ]) {
    assert.equal(series.length, input.windows.length);
    for (const [index, packet] of series.entries()) {
      verify(packet, generation);
      const { issued, expires } = input.windows[index];
      assert.ok(packet.manifest.issued === issued && packet.manifest.expires === expires);
    }
  }
  assert.equal(used.size, Object.keys(files).length);
  const bytes = gzipSync(child.output[3]);
  return {
    pin: sha(bytes),
    gzip: bytes.toString('base64'),
    applicationPages: application.manifest.pages.length,
    cataloguePages: successor[0].manifest.pages.length,
    windows: successor.length,
  };
}

export async function readPageInputs({ project, publishableKey, catalogue, esbuildModule, stage }) {
  assert.match(project,/^[a-z]{20}$/);
  assert.ok(/^sb_publishable_[a-zA-Z0-9_-]+$/.test(publishableKey));
  const url='https://'+project+'.supabase.co/rest/v1/gx_cache?feed_key=eq.discovery%3Arawg%3Aupcoming%3Av1&select=fetched_at,payload&limit=2';
  const feed=await fetch(url,{headers:{apikey:publishableKey},redirect:'error',signal:AbortSignal.timeout(15000)});
  assert.equal(feed.status,200);
  const rows=await feed.json();
  assert.equal(rows.length,1);
  const saved={payload:rows[0].payload,fetched_at:new Date(rows[0].fetched_at).toISOString()};
  stage('verified chart');
  const { results } = await catalogue
    .prepare(
      "SELECT rank,game_id FROM facet WHERE kind='chart' AND key='verdict-250' ORDER BY rank LIMIT 251",
      512,
    )
    .bind()
    .all();
  const ranks = results.map((row) => ['chart', 'verdict-250', row.rank, row.game_id]);
  assert.ok(
    sha(JSON.stringify(ranks)) === 'd5cd37ea7f90a4e01c15bb6d51e9f2c380d3a8cafbea93862fdec967ae2c66c9',
  );
  stage('calendar snapshot');
  const { build } = await import(pathToFileURL(esbuildModule).href);
  const bundle = await build({
    entryPoints: ['src/lib/utils/gx-calendar.ts'],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
  });
  const { filterGXCalendarEntriesByMonth } = await import(
    'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64')
  );
  const response = await fetch(
    'https://proxy.gxcorner.games/new-content/corners/desktop/calendar/rnvh1hw83hx7oihefovrha1k/us/en?LANG=en&COUNTRY=US&LOCALE=en-US',
    { redirect: 'error', signal: AbortSignal.timeout(30000) },
  );
  assert.equal(response.status, 200);
  let size = 0;
  const chunks = [];
  for await (const bytes of response.body) {
    size += bytes.length;
    assert.ok(size < 4000000);
    chunks.push(bytes);
  }
  const raw = Buffer.concat(chunks),
    fetched_at = new Date().toISOString();
  const games = JSON.parse(raw).data.sectionType[0].games;
  const payload = filterGXCalendarEntriesByMonth(games, fetched_at.slice(0, 7));
  const date = new Date(fetched_at);
  const boundary = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
  const next = boundary < date.getTime() + 43200000
    ? filterGXCalendarEntriesByMonth(games, new Date(boundary).toISOString().slice(0, 7))
    : [];
  return { saved, ranks, gxSnapshot: { payload, next, fetched_at, snapshot_version: 2 }, gxPin: sha(raw) };
}
