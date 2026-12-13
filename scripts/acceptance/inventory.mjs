import ts from 'typescript';
import fs from 'node:fs';
import path from 'node:path';

const dir = 'output/acceptance';
fs.mkdirSync(dir, { recursive: true });
const old = new Map(
  fs
    .readFileSync('docs/audits/2026-12-07/ROUTES.tsv', 'utf8')
    .trim()
    .split(/\r?\n/)
    .slice(1)
    .map((line) => {
      const [route, type, handlers, access, source, evidence] = line.split('\t');
      return [route, { type, handlers, access, source, evidence }];
    }),
);
const files = fs
  .readdirSync('src', { recursive: true })
  .map((p) => 'src/' + p.replaceAll('\\', '/'))
  .filter((p) => /\.(tsx?|mjs)$/.test(p) && !p.includes('.test.'));
const known = new Set(files);
const cache = new Map();
const unique = (values) => [...new Set(values)];
const short = (str) => str.replace(/\s+/g, ' ').trim().slice(0, 180);
function inspect(file) {
  if (cache.has(file)) return cache.get(file);
  const raw = fs.readFileSync(file, 'utf8');
  const source = ts.createSourceFile(file, raw, ts.ScriptTarget.Latest, true);
  const dependencies = [],
    entries = [],
    fields = new Set(),
    patterns = [];
  const matches = (regex) => unique(Array.from(raw.matchAll(regex), (m) => m[1]));
  function visit(node) {
    if (
      ts.isImportDeclaration(node) ||
      ts.isExportDeclaration(node) ||
      (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
    ) {
      const spec = node.moduleSpecifier?.text ?? node.arguments?.[0]?.text;
      if (spec && /^(?:@\/|\.)/.test(spec)) {
        const base = spec.startsWith('@/')
          ? 'src/' + spec.slice(2)
          : path.posix.join(path.posix.dirname(file), spec);
        const found = ['', '.ts', '.tsx', '.mjs', '/index.ts', '/index.tsx']
          .map((ext) => base + ext)
          .find((p) => known.has(p));
        if (found) dependencies.push(found);
      }
    }
    if (
      ts.isPropertyAccessExpression(node) &&
      /^(game|item|row|data|filters|user|profile|review|list|params|request|body)$/.test(
        node.expression.getText(source),
      )
    )
      fields.add(node.getText(source));
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(source);
      const props = Object.fromEntries(
        node.attributes.properties
          .filter((p) => p.name)
          .map((p) => [p.name.getText(source), short(p.initializer?.getText(source) ?? 'true')]),
      );
      const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      const kind =
        tag === 'form'
          ? 'form'
          : tag === 'option'
            ? 'option'
            : props.href || ['Link', 'a', 'CatalogueCardDestination'].includes(tag)
              ? 'link'
              : /^(button|input|select|textarea|summary|details|SortDropdown|FilterChips|Pagination|[A-Za-z]+Button)$/.test(
                    tag,
                  ) || Object.keys(props).some((k) => /^on(Click|Submit|Change|KeyDown)/.test(k))
                ? 'control'
                : /^(section|nav|header|footer|main|aside|h[1-4]|SectionHeader|.*Section)$/.test(tag)
                  ? 'section'
                  : null;
      if (kind) {
        const content = ts.isJsxElement(node.parent)
          ? short(node.parent.children.map((c) => c.getText(source)).join(' '))
          : '';
        entries.push({
          kind,
          tag,
          line,
          offset: node.getStart(),
          label: props['aria-label'] || props.title || props.name || content || props.id || tag,
          props: Object.fromEntries(
            Object.entries(props).filter(([k]) => k !== 'className' && k !== 'style'),
          ),
          responsive: props.className?.match(/(?:sm|md|lg|xl|2xl):[\w-]+/g) ?? [],
        });
      }
    }
    if (
      ts.isCallExpression(node) &&
      /^(?:redirect|permanentRedirect|notFound|router\.push|router\.replace)$/.test(
        node.expression.getText(source),
      )
    )
      patterns.push(short(node.getText(source)));
    ts.forEachChild(node, visit);
  }
  visit(source);
  const result = {
    dependencies: unique(dependencies),
    entries,
    fields: [...fields],
    navigation: unique(patterns),
    api: matches(/["'\x60](\/api\/[^\s"'\x60?]*)/g),
    tables: matches(/\.(?:from|rpc)\(\s*['"]([\w-]+)['"]/g),
    parameters: matches(/(?:params|sp|searchParams|formData)\.get\(['"]([\w-]+)['"]\)/gi),
    providers: matches(
      /\b(steam|rawg|igdb|supabase|resend|cloudflare|gx|wikidata|metacritic|d1|gog|epic)\w*/gi,
    ).map((n) => n.toLowerCase()),
    states: matches(
      /\b(loading|isLoading|isPending|isError|error|empty|unavailable|stale|degraded|notFound|unauthorized|forbidden|retry)\b/gi,
    ),
    methods: matches(
      /export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PATCH|PUT|DELETE|OPTIONS|HEAD)\b/g,
    ),
  };
  cache.set(file, result);
  return result;
}
const routes = new Map();
for (const file of files.filter(
  (p) => p.startsWith('src/app/') && /\/(?:page\.tsx|route\.ts|robots\.ts)$/.test(p),
)) {
  const url = file.endsWith('/robots.ts')
    ? '/robots.txt'
    : file
        .slice(7)
        .replace(/\/(page\.tsx|route\.ts)$/, '')
        .replace(/\/\([^/]+\)/g, '') || '/';
  routes.set(url, file);
}
for (const [url, item] of old) if (!routes.has(url)) routes.set(url, item.source);
const records = [],
  rows = [];
for (const [url, file] of routes) {
  const prior = old.get(url);
  const type = url.startsWith('/api/')
    ? 'api'
    : file.endsWith('/page.tsx')
      ? 'page'
      : (prior?.type ?? 'metadata');
  const seen = new Set();
  function walk(f) {
    if (!known.has(f) || seen.has(f)) return;
    seen.add(f);
    for (const d of inspect(f).dependencies) walk(d);
  }
  walk(file);
  if (type === 'page')
    for (let d = path.posix.dirname(file); d.startsWith('src/app'); d = path.posix.dirname(d)) {
      for (const name of ['layout', 'loading', 'error', 'not-found']) walk(d + '/' + name + '.tsx');
    }
  const collect = (k) => unique([...seen].flatMap((f) => inspect(f)[k] ?? [])).sort();
  const handlers = known.has(file) && inspect(file).methods.length ? inspect(file).methods : ['GET'];
  const record = {
    url,
    file,
    type,
    handlers,
    access: prior?.access ?? 'review required',
    prior: prior?.evidence,
    dependencies: [...seen],
    api: collect('api'),
    tables: collect('tables'),
    providers: collect('providers'),
    fields: collect('fields'),
    parameters: collect('parameters'),
    states: collect('states'),
    navigation: collect('navigation'),
  };
  records.push(record);
  function add(id, section, control, input, expected, evidence) {
    rows.push({
      page: url,
      section,
      control,
      input,
      expected,
      actual: 'No behavior evidence',
      backend: url,
      testId: id,
      evidence,
      local: 'unverified',
      protectedCI: 'unverified',
      production: 'unverified',
      blocker: 'Static dependency only',
    });
  }
  for (const method of handlers)
    add(
      method + ' ' + url,
      'route',
      method,
      record.parameters,
      'Correct status, access, response, content and caching',
      file,
    );
  if (type === 'page')
    for (const f of seen)
      for (const e of inspect(f).entries) {
        add(
          url + '@' + f + '#' + e.offset,
          e.kind,
          e.label,
          e.props,
          e.kind === 'link'
            ? 'Resolve intended destination and scope'
            : 'Check rendered behavior, eligibility and keyboard access',
          f + ':' + e.line,
        );
      }
}
const totals = (items) => items.reduce((r, k) => ((r[k] = (r[k] ?? 0) + 1), r), {});
const summary = {
  routes: totals(records.map((r) => r.type)),
  rows: totals(rows.map((r) => r.section)),
  uniqueSourceElements: totals([...cache.values()].flatMap((v) => v.entries.map((e) => e.kind))),
  apiMethods: records.filter((r) => r.type === 'api').reduce((a, r) => a + r.handlers.length, 0),
};
fs.writeFileSync(
  dir + '/routes.json',
  JSON.stringify({ summary, routes: records, modules: Object.fromEntries(cache) }, null, 2),
);
fs.writeFileSync(dir + '/coverage.jsonl', rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
console.log(summary);
