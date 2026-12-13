import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync(process.argv[2], { readOnly: true });
const rows = db
  .prepare('select detail from game order by rank')
  .all()
  .map((x) => JSON.parse(x.detail));
db.close();
const ids = ['steam_app_id', 'rawg_id', 'igdb_id'];
const groups = Object.fromEntries(ids.map((k) => [k, new Map()]));
const counts = {};
const issues = {};
const out = 'output/acceptance';
fs.mkdirSync(out, { recursive: true });
for (const g of rows) {
  for (const [key, val] of Object.entries(g)) {
    counts[key] ??= 0;
    if (val != null && val !== '' && (!Array.isArray(val) || val.length)) counts[key]++;
  }
  for (const k of ids)
    if (g[k]) {
      const matches = groups[k].get(g[k]) ?? [];
      matches.push(g.slug);
      groups[k].set(g[k], matches);
    }
  const check = (name, condition) => {
    if (condition) (issues[name] ??= []).push(g.slug);
  };
  check(
    'invalidDate',
    g.release_date &&
      (!Number.isFinite(Date.parse(g.release_date)) ||
        new Date(g.release_date).toISOString().slice(0, 10) !== g.release_date),
  );
  check(
    'scoreBounds',
    [g.score, g.verdict_score, g.community_score, g.critic_score].some(
      (x) => x != null && (!Number.isFinite(x) || x < 0 || x > 100),
    ),
  );
  check(
    'reviewCount',
    [g.review_count, g.steam_total_count].some((x) => x != null && (!Number.isInteger(x) || x < 0)),
  );
  check(
    'steamIdentity',
    g.steam_url &&
      g.steam_app_id &&
      /\/app\/(\d+)/.test(g.steam_url) &&
      Number(g.steam_url.match(/\/app\/(\d+)/)[1]) !== Number(g.steam_app_id),
  );
  check(
    'checkType',
    /\b(?:demo|soundtrack|wallpaper|benchmark|dedicated server|utility|artbook|editor|sdk|software|bundle|season pass|playtest|toolkit)\b/i.test(
      g.title,
    ),
  );
  check(
    'checkEdition',
    /\b(?:deluxe|ultimate|complete edition|definitive edition|remaster(?:ed)?)\b/i.test(g.title),
  );
  check('priceCurrency', g.price_current > 0 && !g.price_currency);
  check('checkFree', g.is_free === false && g.monetization === 'Free');
  check('checkTime', g.hltb_main > 0 && g.hltb_completionist > 0 && g.hltb_main > g.hltb_completionist);
}
const shared = Object.fromEntries(ids.map((k) => [k, [...groups[k]].filter(([, v]) => v.length > 1)]));
const totals = (obj) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, v.length]));
const summary = { rows: rows.length, counts, flags: totals(issues), sharedIds: totals(shared) };
fs.writeFileSync(out + '/integrity.json', JSON.stringify({ summary, issues, shared }, null, 2));
console.log(summary.flags, summary.sharedIds, issues.checkType?.slice(0, 18));
