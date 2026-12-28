import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

export function browserSettings(project, publicKey, now = Date.now()) {
  if (!/^[a-z0-9]{20}$/.test(project) || !/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(publicKey)) {
    throw Error('Invalid browser binding');
  }
  const { role, ref, exp } = JSON.parse(Buffer.from(publicKey.split('.')[1], 'base64url'));
  if (ref !== project || role !== 'anon' || !Number.isSafeInteger(exp) || exp * 1000 < now + 21600000)
    throw Error('Invalid browser identity');
  return {
    NEXT_PUBLIC_BROWSER_SUPABASE_URL: 'https://' + project + '.supabase.co',
    NEXT_PUBLIC_BROWSER_SUPABASE_ANON_KEY: publicKey,
  };
}

export function inspectRendering(nextDir, renderer, browser) {
  const root = join(nextDir, 'static');
  let credentialChunks = 0;
  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter(x => x.isFile()).map(x => {
    const path = join(x.parentPath, x.name);
    const bytes = readFileSync(path);
    if (x.name.endsWith('.js')) {
      if (bytes.includes('fixture-only') || bytes.includes('127.0.0.1:54321')) throw Error('Fixture in browser');
      if (Object.values(browser).every(v => bytes.includes(v))) credentialChunks++;
    }
    return [relative(root, path).replaceAll('\\', '/'), hash(bytes)];
  }).sort();
  if (credentialChunks !== 1) throw Error('Browser auth missing or duplicated');
  const read = f => JSON.parse(readFileSync(join(nextDir, f)));
  const headers = read('routes-manifest.json').headers.find(v => v.source === '/(.*)').headers;
  const security = Object.fromEntries(headers.map(({ key, value }) => [key, value]));
  if (!security['Content-Security-Policy']?.includes(browser.NEXT_PUBLIC_BROWSER_SUPABASE_URL))
    throw Error('Missing auth origin in CSP');
  const routes = read('prerender-manifest.json').routes;
  const inspectedPaths = Object.keys(routes).filter(p => /^\/(game|developers)\//.test(p));
  if (!inspectedPaths.length || inspectedPaths.some(p => routes[p].initialRevalidateSeconds !== 21600))
    throw Error('Invalid document lifetime');
  return { renderer, nextDir, root, manifest: Buffer.from(JSON.stringify(files)), security, inspectedPaths };
}

// Only the disposable build directory receives the sealed projection. Never
// expose a runner token, database URL or checkpoint key to the Next process.
export function createRenderer({ directory, head, renderer, browser }) {
  if (!/^[0-9a-f]{40}$/.test(head) || !/^[0-9a-f]{64}$/.test(renderer)) throw Error('Missing renderer identity');
  return async function render({ data, manifest, fingerprint, studio, deployment }) {
    const cwd = resolve(directory);
    const inputs = join(cwd, '.verdict-build');
    mkdirSync(inputs);
    for (const [name, bytes] of Object.entries({ 'games.bin': data, 'games.json': manifest, 'studios.json': studio.data }))
      writeFileSync(join(inputs, name), bytes, { flag: 'wx', mode: 0o600 });
    execFileSync(process.execPath, ['node_modules/next/dist/bin/next', 'build'], {
      cwd, timeout: 1200000, stdio: 'ignore',
      env: {
        PATH: process.env.PATH, HOME: cwd, NEXT_TELEMETRY_DISABLED: '1', NODE_ENV: 'production',
        NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fixture-only',
        ...browser, VERDICT_OFFLINE_PILOT_HEAD: head, NEXT_DEPLOYMENT_ID: deployment,
        VERDICT_BUILD_GAME_FINGERPRINT: fingerprint, VERDICT_BUILD_STUDIO_FINGERPRINT: studio.fingerprint,
      },
    });
    return inspectRendering(join(cwd, '.next'), renderer, browser);
  };
}
