import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const [output, date = new Date().toISOString().slice(0, 10), origin = 'https://www.verdict.games'] = process.argv.slice(2);
if (!output || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !/^(?:https:\/\/www\.verdict\.games|http:\/\/127\.0\.0\.1:\d+)$/.test(origin)) {
  throw new Error('Provide an output directory, optional YYYY-MM-DD date, and trusted public or loopback origin.');
}

await mkdir(output, { recursive: true });
const receipts = [];
async function capture(name, path, asText = false) {
  const before = performance.now();
  const receipt = { name, path };
  try {
    const response = await fetch(origin + path, { redirect: 'manual', signal: AbortSignal.timeout(12_000) });
    const text = await response.text();
    const payload = asText ? text : JSON.parse(text);
    Object.assign(receipt, { status: response.status, ms: Math.round(performance.now() - before), bytes: Buffer.byteLength(text),
      cache: response.headers.get('cache-control'), generation: response.headers.get('x-verdict-generation') });
    if (response.ok) {
      await writeFile(join(output, name + (asText ? '.xml' : '.json')), asText ? text : JSON.stringify(payload));
      return payload?.data;
    }
  } catch (error) {
    receipt.error = error.name;
  } finally {
    receipts.push(receipt);
    await writeFile(join(output, 'capture.json'), JSON.stringify({ date, origin, receipts }, null, 2));
  }
}

await capture('sitemap-catalogue', '/sitemap-catalogue.xml', true);
await capture('homepage', '/api/homepage');
await capture('recommendations', '/api/recommendations');
await capture('deals', '/api/gx/deals/snapshot');
await capture('free', '/api/gx/free-to-play');
await capture('subscriptions', '/api/gx/top-games');
await capture('news', '/api/gx/news/feed');

const sorts = ['relevance', 'newest', 'upcoming', 'recently-added', 'top-rated', 'trending'];
for (const sort of sorts) await capture('browse-' + sort, '/api/search?sort=' + sort);
for (const activity of ['popular', 'past', 'established', 'editorial']) {
  await capture('activity-' + activity, '/api/search?sort=trending&activity=' + activity);
}
const year = Number(date.slice(0, 4));
for (const [name, filters] of [
  ['anticipated', 'type=best-of-year'], ['annual-current', 'type=popular-in-year&year=' + year],
  ['annual-prior', 'type=popular-in-year&year=' + (year - 1)],
  ['all-time', 'type=all-time'], ['all-time-last', 'type=all-time&page=13'],
  ['recent', 'type=recent'], ['genre-rpg', 'type=genre&genre=role-playing-games-rpg'],
]) {
  await capture('explore-' + name, '/api/rawg/lists?' + filters);
}

const firstMonth = Number(date.slice(5, 7)) - 1;
for (let offset = -2; offset < 10; offset++) {
  const month = new Date(Date.UTC(year, firstMonth + offset, 1)).toISOString().slice(0, 7);
  await capture('calendar-' + month, '/api/calendar?month=' + month + '&limit=200');
}

const lists = new Set();
for (let page = 1; page <= 5; page++) {
  const result = await capture('curated-page-' + page, '/api/lists?kind=editorial&view=summary&page=' + page);
  if (!result) break;
  for (const list of result.items ?? []) {
    if (/^[a-z0-9-]{1,100}$/.test(list.slug)) lists.add(list.slug);
  }
  if (!result.hasNext) break;
}
for (const slug of lists) await capture('curated-' + slug, '/api/lists/' + slug);
console.log(JSON.stringify({ captures: receipts.length, successful: receipts.filter(item => item.status === 200).length, managedSlugs: lists.size }));
