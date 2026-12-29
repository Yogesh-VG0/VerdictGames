import { steamReviewSummaryForApp } from '../src/lib/external/steam-review-summary.mjs';
import { healthFetch, healthRoute } from './health-fetch.mjs';
import { observeVercel } from './observe-vercel.mjs';
import { pathToFileURL } from 'node:url';

const origin = 'https://www.verdict.games';
const generationHash = /^[a-f0-9]{64}$/;
const gameSlug = /^[a-z0-9-]{1,100}$/;
const propagationWindow = 6 * 60 * 1000;
const popularWindow = 24 * 60 * 60 * 1000;
const additionalActivityProbes = 2;
const reviewCanary = 'age-of-empires-iii-definitive-edition';
const activationGames = [
  { slug: 'counter-strike-2', steamAppId: 730, id: 'b1488368-10a4-424c-b04b-02b045e9071e' },
  { slug: 'marvel-rivals', steamAppId: 2767030, id: '05035f3c-cc92-4579-8f47-359340dcb86e' },
  { slug: 'stardew-valley', steamAppId: 413150, id: 'a47c3af5-61d1-4416-af66-376c528f61e3' },
];
const rotation = [
  ['valheim', 'the-finals', '1080-snowboarding'],
  ['counter-strike-2', 'rayman-legends-retold', '10000000'],
  ['rust', 'ball-x-pit', 'atomic-heart-blood-on-crystal'],
  ['infinity-nikki', 'pillars-of-eternity-ii-deadfire', 'broforce'],
];

export async function checkGameRouteHealth({ now = Date.now(), fetcher = healthFetch } = {}) {
  const slugs = rotation[Math.floor(now / 86_400_000) % rotation.length];
  const results = [];
  for (const slug of slugs) {
    const url = `${origin}/game/${slug}`;
    try {
      const response = await fetcher(url, { redirect: 'manual', signal: AbortSignal.timeout(8_000) });
      if (response.status !== 200 || !response.headers.get('content-type')?.includes('text/html')) {
        await response.body?.cancel();
        results.push({ slug, status: response.status, passed: false });
        if (response.status === 429) break;
        continue;
      }
      const html = await response.text();
      const passed = html.includes(`rel="canonical" href="${url}"`) && /<main[\s>]/i.test(html)
        && !/data-next-error-hint="1"|<h[12][^>]*>Game (?:Not Found|details are temporarily unavailable)</i.test(html);
      results.push({ slug, status: response.status, passed, generation: response.headers.get('x-verdict-generation') });
    } catch (error) {
      results.push({ slug, passed: false, failure: error.name });
    }
  }
  return results;
}

function activityState(observed, detail, now, ranked = true) {
  if (detail?.id !== observed.id || detail?.slug !== observed.slug || detail?.steamAppId !== observed.steamAppId) {
    return 'identity-mismatch';
  }
  const rankedAt = Date.parse(observed.playersUpdatedAt);
  const detailAt = Date.parse(detail.playersUpdatedAt);
  if (!(rankedAt <= now && rankedAt >= now - popularWindow && detailAt <= now) ||
      !Number.isSafeInteger(observed.currentPlayers) || observed.currentPlayers < (ranked ? 1 : 0) ||
      !Number.isSafeInteger(detail.currentPlayers) || detail.currentPlayers < 0) return 'invalid-observation';
  if (detailAt < rankedAt) return now - rankedAt > propagationWindow ? 'overdue' : 'propagating';
  if (detailAt === rankedAt && observed.currentPlayers !== detail.currentPlayers) return 'count-mismatch';
  return 'current';
}

// Next also serializes data into script blocks. Only inspect rendered markup.
function renderedMarkup(html) {
  return html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '').replaceAll('<!-- -->', '');
}

function signedObservation(html) {
  const part = html.match(/>(?:Recent Players|Playing Now|Last Steam observation)<\/span>\s*<span[^>]*>([\d,]+)<\/span>\s*<\/div>\s*<p[^>]*>Observed\s*<time\s+datetime="([^"]+)"/i);
  return part && { currentPlayers: Number(part[1].replaceAll(',', '')), playersUpdatedAt: part[2] };
}

function signedReviewState(html, detail, now) {
  const summary = steamReviewSummaryForApp(detail?.steamReviewSummary, 933110, now);
  if (detail?.id !== '7ccd3c11-2d98-482d-a313-09827119f2fc' ||
      detail.steamAppId !== 933110 || detail.slug !== reviewCanary ||
      !summary?.total || now - summary.observedAt > 86_400_000) return 'invalid-reference';
  const scoped = html.match(/>([A-Za-z][A-Za-z -]{0,59}) on Steam\s+\S+\s+([\d,]+) positive out of ([\d,]+) reviews from Steam purchasers across all languages/);
  if (!scoped) return 'missing';
  return scoped[1] === summary.label && Number(scoped[2].replaceAll(',', '')) === summary.positive &&
    Number(scoped[3].replaceAll(',', '')) === summary.total ? 'current' : 'mismatch';
}

const publicPanel = slug => '/api/games/' + slug + '/reviews?sort=helpful&public=1';

export function observationBudget(slug) {
  if (!gameSlug.test(slug)) throw Error('Invalid observation slug');
  let remaining = 64;
  return request => {
    const { origin: source, pathname, search } = new URL(request.url());
    if (source !== origin || !['GET', 'HEAD'].includes(request.method())) return false;
    const kind = request.resourceType();
    const required = (kind === 'document' && pathname === '/game/' + slug) ||
      (['script','stylesheet'].includes(kind) && pathname.startsWith('/_next/static/')) ||
      (['fetch','xhr'].includes(kind) && (pathname === '/api/games/' + slug ||
        (request.method() === 'GET' && pathname + search === publicPanel(slug))));
    if (!required) return false;
    if (!remaining) return false;
    remaining--;
    return true;
  };
}

async function readBrowserObservation(slug, generation, observedAt, modulePath) {
  let stage = 'driver';
  let detail = 'not-requested';
  let panel = 'not-requested';
  let scriptFailed = false;
  try {
    const { chromium } = await import(pathToFileURL(modulePath).href);
    stage = 'launch';
    // Exercise the same browser path as readers. CI supplies a virtual display.
    const browser = await chromium.launch({ channel: 'chrome', headless: false });
    try {
      const page = await browser.newPage({ serviceWorkers: 'block' });
      // Only the hydrated player observation is checked here. Full artwork and
      // font checks belong in the isolated visual suite.
      const allow = observationBudget(slug);
      const api = '/api/games/' + slug;
      page.on('request', req => {
        if (req.url() === origin + publicPanel(slug)) panel = 'pending';
        if (req.url().split('?')[0] === origin + api) detail = 'pending';
      });
      page.on('response', res => {
        if (res.url() === origin + publicPanel(slug)) panel = 'http-' + res.status();
        if (res.url().split('?')[0] === origin + api) detail = 'http-' + res.status();
        if (res.request().resourceType() === 'script' && res.status() >= 400) scriptFailed = true;
      });
      page.on('requestfailed', req => {
        const url = new URL(req.url());
        if (url.origin !== origin) return;
        if (req.url() === origin + publicPanel(slug)) panel = 'transport';
        if (url.pathname === api) detail = 'transport';
        if (req.resourceType() === 'script' && url.pathname.startsWith('/_next/static/')) scriptFailed = true;
      });
      stage = 'navigation';
      await page.route('**/*', route => allow(route.request()) ? healthRoute(route) : route.abort());
      const response = await page.goto(`${origin}/game/${slug}`, { waitUntil: 'domcontentloaded', timeout: 12_000 });
      if (response?.status() !== 200 || (await response.headerValue('x-verdict-generation')) !== generation) return null;
      if (generation === null && (!await response.headerValue('x-vercel-id') ||
          await response.headerValue('set-cookie') !== null)) return null;
      stage = 'observation';
      const result = await page.waitForFunction(reference => {
        // The shared reviews/activity read starts near Live Stats. Recheck
        // after hydration and layout shifts without relaxing identity or age.
        const anchor = document.querySelector('main [data-game-activity]');
        if (anchor && (anchor.getBoundingClientRect().top < 0 || anchor.getBoundingClientRect().top > innerHeight))
          anchor.scrollIntoView({ block: 'center', behavior: 'instant' });
        for (const time of document.querySelectorAll('main time[datetime]')) {
          const row = time.parentElement?.previousElementSibling;
          if (!row) continue;
          const [label, count] = Array.from(row.querySelectorAll(':scope > span'), span => span.textContent.trim());
          if (!['Recent Players', 'Playing Now', 'Last Steam observation'].includes(label) ||
              !/^[\d,]+$/.test(count ?? '') || !time.getClientRects().length ||
              !(Date.parse(time.dateTime) >= reference)) continue;
          return { currentPlayers: Number(count.replaceAll(',', '')), playersUpdatedAt: time.dateTime };
        }
        return null;
      }, Date.parse(observedAt), { timeout: 12_000 });
      return await result.jsonValue();
    } finally {
      await browser.close();
    }
  } catch (error) {
    // Only fixed stage labels and numeric status codes may leave the browser.
    // Never include a request URL, page contents, headers or exception text.
    const reason = error?.name === 'TimeoutError' ? 'timeout' : 'failed';
    throw new ObservationFailure({stage, reason, detail, panel, scriptFailed});
  }
}

class ObservationFailure extends Error {
  constructor(diagnostic) {
    super('Browser observation unavailable');
    this.diagnostic = diagnostic;
  }
}

function selectActivityProbes(items, now) {
  if (!Array.isArray(items)) return [];
  const leader = items?.[0];
  if (!leader) return [];
  const seen = new Set([leader.slug]);
  const remaining = [];
  for (const game of items.slice(1, 25)) {
    if (seen.has(game?.slug)) continue;
    seen.add(game?.slug);
    remaining.push(game);
  }
  if (!remaining.length) return [leader];
  const start = Math.floor(now / popularWindow) % remaining.length;
  return [leader, ...Array.from({ length: Math.min(additionalActivityProbes, remaining.length) },
    (_, index) => remaining[(start + index) % remaining.length])];
}

// The configured Vercel pin is an explicit choice. A missing generation alone
// must never move a signed check or a publication canary into this mode.
export async function checkPublicCatalogueHealth({ now = Date.now(), fetcher = healthFetch, browserObservation, expectedGeneration,
  vercelChunk, pairPolicy } = {}) {
  const vercel = vercelChunk ? await observeVercel({ chunk: vercelChunk, policy: pairPolicy,
    expectedBuild: expectedGeneration, send: fetcher }) : null;
  if (vercel) {
    const send = fetcher;
    fetcher = async (url, init) => {
      const response = await send(url, init);
      const h = response.headers;
      if (!h.get('x-vercel-id') || h.has('x-verdict-generation') || h.has('set-cookie')) {
        await response.body?.cancel();
        throw Error('Unexpected catalogue delivery');
      }
      return response;
    };
  }
  const startedAt = performance.now();
  const pages = await checkGameRouteHealth({ now, fetcher });
  if (pages.some(page => page.status === 429)) {
    return { pages, signed: false, activitySamples: [], failure: 'rate-limited' };
  }
  const sitemap = await fetcher(origin + (vercel ? '/sitemap.xml' : '/sitemap-catalogue.xml'), {
    method: vercel ? 'GET' : 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(vercel ? 20_000 : 8_000),
    ...(vercel && { headers: { 'accept-encoding': 'gzip, br' } }),
  });
  const generation = sitemap.headers.get('x-verdict-generation');
  const validMap = sitemap.status === 200 && sitemap.headers.get('content-type')?.includes('xml');
  const signed = !vercel && validMap &&
    generationHash.test(generation ?? '') && (expectedGeneration === undefined || generation === expectedGeneration) &&
    pages.every(page => page.passed && page.generation === generation);

  if (vercel) {
    const xml = await sitemap.text();
    if (!validMap || !xml.trimEnd().endsWith('</urlset>') ||
        !xml.includes(`<loc>${origin}/game/palworld</loc>`) || pages.some(page => !page.passed)) {
      return { pages, signed: false, activitySamples: [], failure: 'invalid-vercel-catalogue' };
    }
  }

  const read = async path => {
    const response = await fetcher(origin + path, { redirect: 'manual', signal: AbortSignal.timeout(8_000) });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const body = await response.json();
    return body?.success === true ? body.data : null;
  };
  const popular = await read('/api/search?sort=trending&activity=popular');
  const signedPage = async slug => {
    const response = await fetcher(`${origin}/game/${slug}`, {
      redirect: 'manual', signal: AbortSignal.timeout(8_000),
    });
    if (response.status === 200 && response.headers.get('x-verdict-generation') === generation &&
        response.headers.get('content-type')?.includes('text/html')) {
      const html = renderedMarkup(await response.text());
      if (html.includes(`rel="canonical" href="${origin}/game/${slug}"`)) return html;
      return '';
    }
    await response.body?.cancel();
    return '';
  };
  const sample = [];
  const probes = selectActivityProbes(popular?.items, now);
  if (expectedGeneration !== undefined) {
    if (!probes.length) sample.push({ state: 'no-eligible-observation' });
    for (const target of activationGames) {
      const entry = probes.find(item => item?.slug === target.slug);
      if (!entry) probes.push(target);
      else if (entry.id !== target.id || entry.steamAppId !== target.steamAppId) {
        sample.push({ slug: target.slug, state: 'identity-mismatch' });
      }
    }
  }
  for (const observed of probes) {
    if (!observed?.id || !gameSlug.test(observed.slug ?? '') || !Number.isSafeInteger(observed.steamAppId) ||
        observed.steamAppId <= 0) {
      sample.push({ state: 'invalid-ranked-entry' });
      continue;
    }
    const [activityPage, detail] = await Promise.all([
      signedPage(observed.slug).catch(() => ''), read(`/api/games/${observed.slug}`).catch(() => null),
    ]);
    const ssrObservation = signedObservation(activityPage);
    const checkedAt = now + performance.now() - startedAt;
    const baseline = activationGames.includes(observed) ? { ...detail, ...observed } : observed;
    const dynamic = detail ? activityState(baseline, detail, checkedAt) : 'detail-unavailable';
    const reference = dynamic === 'current' ? detail : observed;
    // Popular rankings require a positive count. A later observation for
    // the same game may legitimately be zero. A newer timestamp on its own
    // never proves a displayed count, whether rendered by the server or client.
    const verifyDisplayed = async actual => {
      if (!actual || actual.playersUpdatedAt == null || actual.currentPlayers == null) return 'missing';
      const at = Date.parse(actual.playersUpdatedAt);
      const state = activityState(reference, { ...reference, ...actual },
        now + performance.now() - startedAt, false);
      if (state !== 'current' || at <= Date.parse(reference.playersUpdatedAt)) return state;
      const latest = await read('/api/games/' + observed.slug).catch(() => null);
      return latest && activityState(reference, latest, now + performance.now() - startedAt, false) === 'current' &&
        Date.parse(latest.playersUpdatedAt) === at && latest.currentPlayers === actual.currentPlayers
        ? 'current' : 'unconfirmed-observation';
    };
    const rendered = ssrObservation && await verifyDisplayed(ssrObservation);
    let hydrated = 'not-run';
    let browserDiagnostic;
    // Signed pages are published with their observation, so overdue HTML stays
    // an alert there. Vercel serves the previous cached page once while it
    // regenerates. Accept that only after a browser shows the current reading.
    if ((signed || vercel) && activityPage && (!ssrObservation || vercel && rendered === 'overdue') && browserObservation &&
        (dynamic === 'current' || dynamic === 'propagating')) {
      try {
        const actual = await browserObservation(observed.slug, generation, reference.playersUpdatedAt);
        hydrated = await verifyDisplayed(actual);
      } catch (error) {
        if (error instanceof ObservationFailure) browserDiagnostic = error.diagnostic;
        hydrated = 'unavailable';
      }
    }
    sample.push({ slug: observed.slug, state: dynamic, [vercel ? 'vercelHtml' : 'signedHtml']: rendered ||
      (vercel && activityPage.includes('data-steam-activity="deferred"') ? 'deferred' : 'missing'), browser: hydrated, ...(browserDiagnostic && {browserDiagnostic}),
      rankedObservedAt: observed.playersUpdatedAt ?? null, detailObservedAt: detail?.playersUpdatedAt ?? null });
  }
  const [reviewPage, reviewReference] = await Promise.all([
    signedPage(reviewCanary), read(`/api/games/${reviewCanary}`),
  ]);
  const signedScore = reviewPage.match(/<title>[^<]*\b(\d{1,3})\/100 Verdict\b[^<]*<\/title>/i);
  const verdict = reviewReference?.verdictScore ?? reviewReference?.score;
  return { pages, generation, signed: Boolean(signed), ...(vercel && { vercel }),
    activity: sample[0] ?? { state: 'no-eligible-observation' }, activitySamples: sample,
    review: { slug: reviewCanary, state: signedReviewState(reviewPage, reviewReference, now + performance.now() - startedAt),
      verdict: !signedScore || !Number.isInteger(verdict) ? 'missing' :
        Number(signedScore[1]) === verdict ? 'current' : 'mismatch' } };
}

export function catalogueHealthAccepted({ signed, activitySamples, review, vercel }) {
  const inWindow = state => ['current', 'propagating'].includes(state);
  const delivery = vercel ? !signed && vercel.detail && vercel.denied && vercel.games >= 30 : signed;
  return Boolean(delivery && activitySamples.length > 0 && activitySamples.every(sample => {
    const html = vercel ? sample.vercelHtml : sample.signedHtml;
    return inWindow(sample.state) && (inWindow(html) || ((html === 'missing' || vercel && (html === 'overdue' || html === 'deferred')) && sample.browser === 'current'));
  }) && review?.state === 'current' && review.verdict === 'current');
}

// Surface stale first-paint data even when hydration has recovered. Only use
// counters in the workflow annotation, never text from provider responses.
export function activityRecoveryWarning({ vercel, activitySamples }) {
  if (!vercel) return null;
  const recovered = activitySamples.filter(sample => sample.browser === 'current' &&
    ['current', 'propagating'].includes(sample.state));
  const overdue = recovered.filter(sample => sample.vercelHtml === 'overdue').length;
  const missing = recovered.filter(sample => sample.vercelHtml === 'missing').length;
  if (!overdue && !missing) return null;
  return '::warning title=Player activity recovered after hydration::' +
    `Browser confirmed current activity after ${overdue} overdue and ${missing} missing server readings. Check regeneration if this repeats.`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const modulePath = process.env.PLAYWRIGHT_MODULE_PATH;
  const browserObservation = modulePath && ((slug, generation, observedAt) =>
    readBrowserObservation(slug, generation, observedAt, modulePath));
  const results = await checkPublicCatalogueHealth({ browserObservation, expectedGeneration: process.env.EXPECTED_CATALOGUE_GENERATION,
    vercelChunk: process.env.VERDICT_VERCEL_HOME_CHUNK, pairPolicy: process.env.CATALOGUE_PAIR_POLICY_ENABLED });
  console.log(JSON.stringify(results));
  const warning = activityRecoveryWarning(results);
  if (warning) console.warn(warning);
  if (!catalogueHealthAccepted(results)) process.exitCode = 1;
}
