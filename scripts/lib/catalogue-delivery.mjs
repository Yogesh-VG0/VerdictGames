import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { catalogueRevision } from '../../src/lib/catalogue-revision.mjs';
import { withdrawnCatalogueFallback } from '../../src/lib/catalogue-withdrawal-fallback.ts';
import { completeStudioRoutes } from './complete-studio-routes.mjs';
import { compileCatalogueRoutes } from './catalogue-routes.mjs';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { inspectTrial, stageCatalogueAssets } from './catalogue-preview.mjs';

// Offline bundler. Use the same approved release and client receipt as the
// preview. No environment variables, API credentials or public route bindings.
export function buildCatalogueDelivery({ current, index, assets, security, bundle, studioSource }) {
  const { release, generation, deployment } = inspectTrial(current);
  const paths = Object.keys(index);
  if (JSON.stringify([...paths].sort()) !== JSON.stringify([...current.paths].sort())) {
    throw Error('Catalogue route set differs from client receipt');
  }
  // Derive memberships from the independent source, never from rendered output.
  // Do not include this projection in the Worker or its public assets.
  let studioMembers;
  if (paths.some(path => path.startsWith('/developers/'))) {
    if (!studioSource) throw Error('Missing independent studio projection');
    studioMembers = completeStudioRoutes(studioSource.rows, studioSource.inventory).members;
  }
  const { capturedAt } = release;
  const { table, parts } = compileCatalogueRoutes({
    index,
    assets,
    capturedAt,
    generation,
    deployment,
    revision: catalogueRevision,
    studioMembers,
    withdrawn: withdrawnCatalogueFallback,
  });
  const headers = {};
  for (const name of [
    'Content-Security-Policy',
    'X-Frame-Options',
    'X-Content-Type-Options',
    'Strict-Transport-Security',
    'Referrer-Policy',
    'Permissions-Policy',
  ]) {
    const value = security[name];
    if (typeof value !== 'string' || !value.trim() || /[\r\n]|localhost|127\.0\.0\.1/.test(value))
      throw Error('Invalid catalogue headers');
    headers[name] = value;
  }
  const settings = {
    table,
    parts,
    capturedAt,
    generation,
    deployment,
    revision: catalogueRevision,
    security: headers,
  };
  // Serve only on exact same-zone routes. An unmatched request must keep
  // its original method and credentials, and never follow a redirect here.
  const contents = `
    import { createCatalogueWorker } from './catalogue-worker.mjs';
    const worker = createCatalogueWorker(${JSON.stringify(settings)}, req => fetch(req, {redirect:'manual'}));
    export default {
      fetch(req, env, ctx) {
        const ready = env.CLIENT_SHA256 === '${current.checked.client}';
        return worker.fetch(req, ready ? env : { ...env, ACTIVE_GENERATION:'off' }, ctx);
      }
    };
  `;
  const result = bundle({
    stdin: { contents, resolveDir: import.meta.dirname },
    platform: 'neutral',
    bundle: true,
    external: ['node:crypto'],
    write: false,
    format: 'esm',
    minify: true,
  });
  if (result.outputFiles.length !== 1) throw Error('Unexpected Worker outputs');
  const script = result.outputFiles[0].text;
  const bytes = gzipSync(script).length;
  if (bytes >= 3000000) throw Error('Worker compressed size exceeds release budget');
  const config = {
    main: 'index.mjs',
    compatibility_date: '2026-11-10',
    compatibility_flags: ['nodejs_compat'],
    workers_dev: false,
    preview_urls: false,
    assets: {
      directory: '../packs',
      binding: 'ASSETS',
      run_worker_first: true,
      html_handling: 'none',
      not_found_handling: 'none',
    },
    services: [{ binding: 'LEDGER', service: 'verdictgames-withdrawal-ledger-rehearsal' }],
    vars: {
      CLIENT_SHA256: 'off',
      ACTIVE_GENERATION: 'off',
      PUBLIC_GENERATION: 'off',
      FLIGHT_GENERATION: 'off',
    },
  };
  return { config, script, bytes, digest: createHash('sha256').update(script).digest('hex') };
}

// Publishable files are split into two independent directories. Nothing in the
// public tree can contain an HTML/Flight pack, Worker source or release metadata.
export function stageCatalogueDelivery(out, options) {
  if (existsSync(out)) throw Error('Output already exists');
  const { current, previous, assets } = options;
  const { config, script, bytes, digest } = buildCatalogueDelivery(options);
  const tmp = mkdtempSync(join(dirname(out), '.delivery-'));
  try {
    const client = stageCatalogueAssets(join(tmp, 'client'), current, previous);
    const worker = join(tmp, 'catalogue');
    // Wrangler --no-bundle also discovers .bin modules below the entry point.
    // Keep static packs outside that tree to avoid a second upload as Worker code.
    const packs = join(tmp, 'packs');
    mkdirSync(worker);
    mkdirSync(packs, { recursive: true });
    let storage = 0;
    for (const [key, file] of assets) {
      if (!/^\/[a-f0-9]{64}\.bin$/.test(key) ||
          '/' + createHash('sha256').update(file).digest('hex') + '.bin' !== key)
        throw Error('Pack drift during staging');
      storage += file.length;
      writeFileSync(join(packs, key.slice(1)), file, { flag: 'wx' });
    }
    writeFileSync(join(worker, config.main), script, { flag: 'wx' });
    writeFileSync(join(worker, 'wrangler.json'), JSON.stringify(config), { flag: 'wx' });
    const { generation, deployment, capturedAt, expires } = current.release;
    if (Date.now() < capturedAt || Date.now() >= expires) throw Error('Expired while staging');
    const receipt = {
      generation, deployment, capturedAt, expires, client, active: false,
      worker: { digest, gzip: bytes, files: assets.size, storage },
    };
    writeFileSync(join(tmp, 'receipt.json'), JSON.stringify(receipt), { flag: 'wx' });
    renameSync(tmp, out);
    return receipt;
  } finally {
    rmSync(tmp, { force: true, recursive: true });
  }
}
