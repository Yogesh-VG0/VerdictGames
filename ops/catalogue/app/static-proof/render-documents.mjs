import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { slugify } from '../../../../src/lib/utils/slug-format.mjs';
import { isPublicContentAllowed } from '../../../../src/lib/utils/public-safety.mjs';
import { catalogueDeveloperSlugs } from '../../publication/visibility-export.mjs';
import { migrationDigest } from '../../publication/reconcile-current-data.mjs';

const canonical = 'https://www.verdict.games/';
const assetPrefix = '/catalogue-runtime';
const slug = /^[a-z0-9-]{1,100}$/;
const studio = /^[a-z0-9_-]{1,150}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const runtime = /^_next\/static\/[a-zA-Z0-9_./%\[\]-]+\.(?:js|css|woff2?|ttf)$/;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const maximumInputBytes = 8 * 1024 * 1024;
const fullInputBytes = 80 * 1024 * 1024;
const maximumCatalogueGames = 15_000;
const checksum = /^[a-f0-9]{64}$/;
const projectOrigin = 'https://vjzsvnaswronkctazarn.supabase.co';
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const embeddedActivityCard = />(?:Recent Players|Playing Now|Last Steam observation)<\/span>\s*<span[^>]*>[\d,]+<\/span>/i;
const serializedActivityField = /(?:\\)?"(?:currentPlayers|playersUpdatedAt)(?:\\)?"\s*:/;
const generatedActivityClaim = /Active community with [\d,.\u00a0\u202f ]+ concurrent players|Healthy player count of [\d,.\u00a0\u202f ]+ concurrent/;

function readBrowserAuth(env) {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  assert.ok(/^https:\/\/[a-z0-9]{20}\.supabase\.co\/?$/.test(url ?? ''), 'Expected the public Supabase project origin');
  if (!/^sb_publishable_[a-zA-Z0-9_-]{12,}$/.test(key ?? '')) {
    const parts = key?.split('.') ?? [];
    assert.ok(parts.length === 3 && parts.every(part => /^[a-zA-Z0-9_-]+$/.test(part)), 'Expected a public Supabase browser key');
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    assert.ok(claims.role === 'anon' && claims.ref === new URL(url).hostname.split('.')[0], 'Supabase browser key is outside the public project');
  }
  return { NEXT_PUBLIC_SUPABASE_URL: url, NEXT_PUBLIC_SUPABASE_ANON_KEY: key };
}

export function validateDocumentInput(input) {
  const { games, gameSlugs, developerSlugs } = input;
  assert.ok(Array.isArray(games) && games.length > 0 && games.length <= 500 && Array.isArray(gameSlugs) &&
    Array.isArray(developerSlugs) && gameSlugs.length > 0 && gameSlugs.length <= 8 && developerSlugs.length <= 8,
  'Document input exceeds the bounded release cohort');
  return validateRoutes(input);
}

function validateRoutes({ games, gameSlugs, developerSlugs }) {
  const bySlug = new Map();
  const ids = new Set();
  for (const game of games) {
    assert.ok(uuid.test(game.id) && slug.test(game.slug) && typeof game.title === 'string' && game.title.length > 0 &&
      typeof game.developer === 'string' && Array.isArray(game.genres) && Array.isArray(game.tags) &&
      !game.is_adult && isPublicContentAllowed(game) && !bySlug.has(game.slug) && !ids.has(game.id),
    'Document input contains a duplicate or ineligible game');
    bySlug.set(game.slug, game);
    ids.add(game.id);
  }
  const developers = new Set(games.filter(game => game.cover_image).map(game => slugify(game.developer)));
  assert.ok(new Set(gameSlugs).size === gameSlugs.length && gameSlugs.every(value => bySlug.has(value)) &&
    new Set(developerSlugs).size === developerSlugs.length && developerSlugs.every(value => studio.test(value) && developers.has(value)),
  'A requested public route is absent from the admitted input');
  return [...gameSlugs.map(value => 'game/' + value), ...developerSlugs.map(value => 'developers/' + value)];
}

function configureRoute(project, route, original, incumbentImport, replacement, list) {
  const path = `src/app/${route}/[slug]/page.tsx`;
  const input = readFileSync(join(root, path), 'utf8').replaceAll('\r\n', '\n');
  const marker = 'export function generateStaticParams() { return []; }';
  assert.ok(input.includes(marker) && input.includes(incumbentImport), 'Public route no longer has the reviewed export contract');
  const source = input.replace(incumbentImport, '').replace(new RegExp(`\\b${original}\\b`, 'g'), replacement).replace(marker, `
import { ${replacement}, catalogueRenderInput } from '@/lib/catalogue-render-input';
export const dynamicParams = false;
export function generateStaticParams() { return catalogueRenderInput().${list}.map(slug => ({ slug })); }`);
  mkdirSync(join(project, dirname(path)), { recursive: true });
  writeFileSync(join(project, path), source);
}

export function inspectRenderedDocuments(out, routes, maximumFiles = 256, fullRender = false) {
  const admitted = fullRender ? new Set(routes) : null;
  const hashes = {};
  const requiredRuntime = new Set();
  for (const route of routes) {
    const name = route + '.html';
    const bytes = readFileSync(join(out, name));
    const html = bytes.toString('utf8');
    assert.ok(bytes.length <= 2 * 1024 * 1024 && html.includes('<main') &&
      html.includes(`rel="canonical" href="${canonical}${route}"`) &&
      !html.includes('data-next-error-hint="1"'), `Rendered catalogue page has an unexpected identity: ${route}`);
    assert.ok(/<footer\b[^>]*>[\s\S]*?Made by\s+<a href="https:\/\/yogeshv\.me"[^>]*>Yogesh Vadivel<\/a>[\s\S]*?<\/footer>/.test(html),
      'Rendered catalogue page lacks its creator backlink: ' + route);
    assert.ok(!embeddedActivityCard.test(html) && !serializedActivityField.test(html) && !generatedActivityClaim.test(html),
      'Rendered catalogue page embeds stale activity instead of fetching the observation: ' + route);
    if (admitted) {
      for (const [, target] of html.matchAll(/href="\/((?:game|developers)\/[^"?#]+)/g)) {
        assert.ok(admitted.has(target), 'Unpublished catalogue link from ' + route + ' to ' + target);
      }
    }
    const refs = [...html.matchAll(/(?:src|href)="((?:\/catalogue-runtime)?\/_next\/static\/[^"?]+)(?:\?[^"\s]*)?"/g)];
    assert.ok(refs.length > 0, 'A rendered route is missing its public runtime');
    for (const [, href] of refs) {
      assert.ok(href.startsWith(assetPrefix + '/'), 'A rendered route references an unstaged or unroutable runtime asset');
      requiredRuntime.add(decodeURIComponent(href.slice(assetPrefix.length + 1)));
    }
    hashes[name] = hash(bytes);
  }
  const base = join(out, '_next', 'static');
  const assets = readdirSync(base, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());
  for (const entry of assets) {
    const path = join(entry.parentPath, entry.name);
    const name = path.slice(out.length + 1).split(sep).join('/');
    if (!runtime.test(name)) continue;
    const { size } = statSync(path);
    assert.ok(size <= 2 * 1024 * 1024, 'The rendered route runtime exceeds its byte limit');
    hashes[name] = hash(readFileSync(path));
  }
  assert.ok(Object.keys(hashes).length > routes.length && Object.keys(hashes).length <= maximumFiles,
    'Rendered pages contain an unexpected runtime inventory');
  assert.ok([...requiredRuntime].every(name => Object.hasOwn(hashes, name)),
    'A rendered route references an unstaged or unroutable runtime asset');
  return hashes;
}

export function renderCatalogueDocuments(inputFile, directory, browser = process.env) {
  const inputBytes = readFileSync(inputFile);
  assert.ok(inputBytes.length <= maximumInputBytes, 'Document input exceeds the byte limit');
  const input = JSON.parse(inputBytes.toString('utf8'));
  const routes = validateDocumentInput(input);
  return renderDocuments(inputBytes, input, routes, directory, readBrowserAuth(browser));
}

export function validateSealedCatalogueInput(inputBytes, expectedInputSha256, { source, d1Receipt, projection }, now = Date.now()) {
  assert.ok(inputBytes.length <= fullInputBytes && checksum.test(expectedInputSha256 ?? '') &&
    hash(inputBytes) === expectedInputSha256, 'Full render input differs from its reviewed digest');
  assert.ok(source?.kind === 'frozen-projection' && source.complete === true &&
    Number.isSafeInteger(source.sealedAt) && source.sealedAt <= now && checksum.test(source.controlsSha256 ?? '') &&
    checksum.test(source.projectionSha256 ?? '') && source.projectionSha256 === d1Receipt?.projectionDigest,
  'Full catalogue rendering requires one sealed source and its corresponding D1 projection');
  const input = JSON.parse(inputBytes.toString('utf8'));
  assert.ok(Array.isArray(input.games) && Array.isArray(input.gameSlugs) &&
    Array.isArray(input.developerSlugs) &&
    input.games.length > 0 && input.games.length <= maximumCatalogueGames && input.gameSlugs.length === input.games.length,
  'Full render requires exactly one route for every eligible game');
  const routes = validateRoutes(input);
  assert.deepEqual([...input.developerSlugs].sort(), catalogueDeveloperSlugs(input.games),
    'The full render requires every eligible developer route');
  const identities = input.games.map(({ id, slug }) => [id, slug]).sort();
  assert.equal(migrationDigest(identities), d1Receipt.visibleIdentitySha256,
    'Full rendered identity inventory differs from the certified D1 projection');
  assert.ok(Array.isArray(projection?.games) && projection.games.length === input.games.length &&
    migrationDigest(projection) === d1Receipt.projectionDigest, 'The supplied catalogue projection is outside the D1 receipt');
  const byId = new Map(projection.games.map(game => [game.id, game]));
  assert.equal(byId.size, projection.games.length, 'The certified projection contains duplicate game IDs');
  assert.ok(input.games.every(game => byId.has(game.id) &&
    migrationDigest(game) === migrationDigest(byId.get(game.id))),
  'The rendered fields differ from the sealed game records');
  return { input, routes };
}

export function renderSealedCatalogueDocuments(inputFile, directory, expectedInputSha256, evidence, browser = process.env) {
  const inputBytes = readFileSync(inputFile);
  const { input, routes } = validateSealedCatalogueInput(inputBytes, expectedInputSha256, evidence);
  const auth = readBrowserAuth(browser);
  assert.equal(new URL(auth.NEXT_PUBLIC_SUPABASE_URL).origin, projectOrigin, 'Full render requires the incumbent public Auth project');
  return renderDocuments(inputBytes, input, routes, directory, auth,
    { fullRender: true, cpus: 4, timeout: 900_000, maximumFiles: routes.length + 256 });
}

// This entry point has no production credentials and cannot stage a release.
export function renderCatalogueAudit(inputFile, directory) {
  const inputBytes = readFileSync(inputFile);
  assert.ok(inputBytes.length <= fullInputBytes, 'Audit input exceeds the local byte limit');
  const input = JSON.parse(inputBytes.toString('utf8'));
  assert.ok(input.games.length > 0 && input.games.length <= maximumCatalogueGames && Array.isArray(input.developerSlugs) &&
    input.gameSlugs.length === input.games.length, 'Audit requires one route per game');
  const routes = validateRoutes(input);
  assert.deepEqual([...input.developerSlugs].sort(), catalogueDeveloperSlugs(input.games),
    'The full render requires every eligible developer route');
  return renderDocuments(inputBytes, input, routes, directory, {
    NEXT_PUBLIC_SUPABASE_URL: 'https://aaaaaaaaaaaaaaaaaaaa.supabase.co',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_catalogue_audit_fixture',
  }, { fullRender: true, cpus: 4, timeout: 900_000, maximumFiles: routes.length + 256 });
}

function renderDocuments(inputBytes, input, routes, directory, publicAuth, { fullRender = false, cpus = 2, timeout = 180_000, maximumFiles = 256 } = {}) {
  const project = resolve(directory);
  mkdirSync(project);
  const copy = path => cpSync(join(root, path), join(project, path), { recursive: true });
  for (const path of ['package.json', 'package-lock.json', 'tsconfig.json', 'postcss.config.mjs', 'public', 'src/components', 'src/hooks',
    'src/lib', 'src/app/layout.tsx', 'src/app/globals.css', 'src/app/providers.tsx', 'src/app/favicon.ico', 'src/app/icon.png',
    'scripts/lib/guarded-catalogue-write.mjs']) copy(path);
  const tsconfig = JSON.parse(readFileSync(join(project, 'tsconfig.json'), 'utf8'));
  tsconfig.exclude.push('**/*.test.ts', '**/*.test.tsx', '**/*.test.mjs');
  writeFileSync(join(project, 'tsconfig.json'), JSON.stringify(tsconfig));
  const settings = `import { readFileSync } from 'node:fs';
export default { output: 'export', assetPrefix: '${assetPrefix}', images: { unoptimized: true }, experimental: { cpus: ${cpus} },
  generateBuildId: async () => readFileSync('render-build-id.txt', 'utf8') };`;
  writeFileSync(join(project, 'next.config.mjs'), settings);
  cpSync(new URL('./render-input.ts', import.meta.url), join(project, 'src/lib/catalogue-render-input.ts'));
  configureRoute(project, 'game', 'loadGameDetail', '  loadGameDetail,\n', 'loadExportGame', 'gameSlugs');
  if (input.developerSlugs.length) {
    configureRoute(project, 'developers', 'loadDeveloperHub', ', loadDeveloperHub', 'loadExportDeveloper', 'developerSlugs');
  }
  const build = createHash('sha256').update(JSON.stringify(publicAuth));
  const files = readdirSync(project, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());
  const names = files.map(entry => join(entry.parentPath, entry.name).slice(project.length + 1).split(sep).join('/')).sort();
  for (const name of names) build.update(name + '\0').update(hash(readFileSync(join(project, name))));
  writeFileSync(join(project, 'render-build-id.txt'), build.digest('hex').slice(0, 32));
  const inputPath = join(project, 'render-input.json');
  writeFileSync(inputPath, inputBytes);
  symlinkSync(join(root, 'node_modules'), join(project, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  // The export uses sealed public source data. Preserve build tool paths, but
  // do not inherit the protected publisher, provider or database credentials.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(?:path|systemroot|windir|comspec|pathext|home|userprofile|tmp|temp|tmpdir|lang)$/i.test(key)));
  const result = spawnSync(process.execPath, [join(root, 'node_modules/next/dist/bin/next'), 'build', '--webpack'], {
    cwd: project, env: { ...env, ...publicAuth, CATALOGUE_RENDER_INPUT: inputPath, CATALOGUE_FULL_RENDER: fullRender ? '1' : '0', NEXT_TELEMETRY_DISABLED: '1' },
    timeout, stdio: 'inherit',
  });
  assert.ok(!result.error && result.status === 0, 'The bounded Next export failed');
  const out = join(project, 'out');
  const hashes = inspectRenderedDocuments(out, routes, maximumFiles, fullRender);
  return { out, routes, hashes };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [input, directory, mode, evidence, expectedInputSha256] = process.argv.slice(2);
  assert.ok(input && directory, 'Supply a validated public projection and a new render directory');
  assert.ok(!mode || mode === '--sealed-catalogue' && evidence && expectedInputSha256,
    'Full rendering requires the reviewed source and D1 evidence file and input hash');
  const result = mode
    ? renderSealedCatalogueDocuments(input, directory, expectedInputSha256, JSON.parse(readFileSync(evidence, 'utf8')))
    : renderCatalogueDocuments(input, directory);
  writeFileSync(join(directory, 'rendered-documents.json'), JSON.stringify(result, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ documents: result.routes.length, assets: Object.keys(result.hashes).length }));
}
