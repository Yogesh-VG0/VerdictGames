import { appendFileSync } from 'node:fs';

const canonical = 'https://www.verdict.games';
const routes = ['/', '/search', '/explore', '/calendar', '/sitemap.xml'];
const minimumCoverageMs = 90 * 60_000;

const results = await Promise.all(routes.map(async path => {
  try {
    const response = await fetch(canonical + path, {
      method: path === '/' ? 'GET' : 'HEAD',
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
    const deadline = response.headers.get('x-verdict-pages-until');
    await response.body?.cancel();
    return { path, status: response.status, deadline };
  } catch {
    return { path, status: 'unreachable', deadline: null };
  }
}));

const home = results[0];
const expiry = /^\d{13}$/.test(home.deadline ?? '') ? Number(home.deadline) : null;
const observedAt = Date.now();
const coverage = expiry ? new Date(expiry).toISOString() : 'unavailable';
const failures = results.filter(result => result.status !== 200).map(result => result.path);
if (expiry === null || expiry - observedAt < minimumCoverageMs) failures.push('homepage coverage under 90 minutes');

const summary = [
  '## Public page availability',
  '',
  `Observed ${new Date(observedAt).toISOString()}. Prepared pages valid through ${coverage}.`,
  '',
  '| Route | Status |',
  '| --- | --- |',
  ...results.map(({ path, status }) => `| ${path} | ${status} |`),
];
console.log(summary.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.join('\n') + '\n');
if (failures.length > 0) {
  console.error(`::error title=Verdict Games availability requires attention::${failures.join(', ')}`);
  process.exitCode = 1;
}
