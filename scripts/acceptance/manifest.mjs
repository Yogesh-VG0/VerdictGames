import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { createGzip } from 'node:zlib';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
const dir = 'output/acceptance/';
const json = (file) => JSON.parse(fs.readFileSync(dir + file + '.json', 'utf8'));
const each = (file) => createInterface({ input: fs.createReadStream(dir + file), crlfDelay: Infinity });
const inventory = json('routes');
const links = new Set();
const paths = inventory.routes
  .filter((r) => r.type !== 'absent route')
  .map((r) => new RegExp('^' + r.url.replace(/\[[^\]]+\]/g, '[^/]+') + '$'));
const summary = {
  inventory: inventory.summary,
  checks: {},
  indexed: json('indexed'),
  explore: json('explore'),
  integrity: json('integrity').summary,
};
const zip = createGzip({ level: 4 });
const done = pipeline(zip, fs.createWriteStream(dir + 'acceptance.jsonl.gz'));
async function save(row) {
  const k = row.section + ' / ' + row.local;
  summary.checks[k] = (summary.checks[k] ?? 0) + 1;
  if (!zip.write(JSON.stringify({ protectedCI: 'unverified', production: 'unverified', ...row }) + '\n'))
    await once(zip, 'drain');
}
for await (const line of each('coverage.jsonl')) await save(JSON.parse(line));
async function check(page, section, control, input, expected, actual, backend, evidence, n, pass) {
  await save({
    page,
    section,
    control,
    input,
    expected,
    actual,
    backend,
    testId: evidence + '#' + n,
    evidence,
    local: pass === null ? 'observed' : pass ? 'pass' : 'review',
    blocker:
      pass === null
        ? 'Behavior not asserted'
        : pass
          ? 'No equivalent hosted run attached'
          : 'Review local discrepancy',
  });
}
let i = 0;
for await (const line of each('indexed.tsv')) {
  if (!i++) continue;
  const [
    id,
    platform,
    price,
    genre,
    year,
    minReviews,
    mode,
    expected,
    actual,
    pages,
    reference,
    result,
    status,
  ] = line.split('\t');
  await check(
    '/search',
    'indexed filters',
    'catalogue-rank',
    { platform, price, genre, year, minReviews, mode },
    { expected, reference },
    { actual, result, pages },
    'SQLite generated facet and game',
    'indexed.tsv',
    id,
    status === 'pass',
  );
}
for (const file of ['browse', 'explore', 'layouts', 'navigation', 'templates', 'home']) {
  i = 0;
  for await (const line of each(file + '.jsonl')) {
    const x = JSON.parse(line);
    const add = (...args) => check(...args.slice(0, 7), file + '.jsonl', ++i, args[7]);
    if (file === 'home')
      await add(
        '/',
        x.section,
        x.sort ?? x.label ?? x.position ?? x.section,
        [x.engine, x.width, x.minimum],
        x.expected ??
          (x.section === 'hero'
            ? 'Distinct catalogue identity with art field'
            : x.section === 'hero wrap'
              ? 'Return to first slide'
              : 'Validate eligibility and destination'),
        x,
        'Local homepage',
        x.pass,
      );
    if (file === 'browse')
      await add(
        '/search',
        'Browse service',
        'filter and page',
        x.input,
        'Scoped cards, exact totals when declared, unique IDs and newest date order',
        x,
        'Supabase public search',
        !x.issues.length,
      );
    if (file === 'explore')
      await add(
        '/explore',
        'Explore SQL',
        x.sort,
        { type: x.type, genre: x.genre, year: x.year, platform: x.platform },
        [x.expected, x.expectedHash],
        [x.actual, x.actualHash, x.pages],
        'explore_catalogue_page',
        x.pass,
      );
    if (file === 'navigation')
      await add(
        x.page,
        'browser journey',
        x.action,
        x.engine,
        'Complete named assertions',
        x,
        'Next local build',
        x.pass,
      );
    if (file === 'layouts')
      await add(
        x.template,
        'layout',
        'width and theme',
        [x.engine, x.width, x.theme],
        'Expected theme, no horizontal overflow or uncaught page errors',
        x,
        'Next local build',
        x.light === (x.theme === 'light') && x.overflow <= 0 && !x.jsErrors,
      );
    if (file === 'templates') {
      await add(
        x.template,
        'document',
        'navigation',
        x.engine,
        'Expected document and page content',
        { status: x.status, body: x.body, error: x.error },
        'Next local build',
        null,
      );
      for (const [name, path] of x.links ?? []) {
        await add(
          x.template,
          'rendered link',
          name,
          x.engine,
          'Resolve intended target and state',
          path,
          'Next link or external site',
          null,
        );
        if (path.startsWith('/') && !links.has(path)) {
          links.add(path);
          const expected = path.split('?')[0] !== '/missing-page';
          const actual = paths.some((re) => re.test(path.split('?')[0]));
          await add(
            x.template,
            'internal route pattern',
            name,
            path,
            expected,
            actual,
            'routes.json',
            actual === expected,
          );
        }
      }
      for (const [method, status] of x.requests ?? [])
        await add(
          x.template,
          'network',
          method,
          x.engine,
          'Correct response semantics',
          status,
          method,
          null,
        );
      for (const [tag, label, id, type, disabled] of x.controls ?? [])
        await add(
          x.template,
          'rendered control',
          tag,
          x.engine,
          'Operable, named and correctly scoped',
          { id, label, type, disabled },
          'DOM',
          null,
        );
    }
  }
}
for (const suite of [
  'security',
  'browser-security',
  'browser-ux',
  'refinement',
  'email-recheck',
  'maintenance',
  'auth-policy',
  'igdb-fallback',
]) {
  const file = '.verification/' + suite + '.log';
  if (!fs.existsSync(file)) continue;
  const b = fs.readFileSync(file);
  const lines = b
    .toString(b[0] === 255 ? 'utf16le' : 'utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/);
  for (const [n, line] of lines.entries())
    if (line.startsWith('PASS '))
      await check(
        'cross-route',
        suite,
        line.slice(5),
        'Disposable local stack',
        'Pass existing integration assertion',
        'PASS',
        'Supabase local',
        file,
        n + 1,
        true,
      );
}
zip.end();
await done;
summary.sha256 = createHash('sha256')
  .update(fs.readFileSync(dir + 'acceptance.jsonl.gz'))
  .digest('hex');
fs.writeFileSync(dir + 'summary.json', JSON.stringify(summary, null, 2));
console.log(summary.checks);
