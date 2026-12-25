// Offline only: node scripts/audit-catalogue-identity.mjs --games a.json[,b.json] --at 2026-12-26T00:00:00Z
//   [--steam evidence.jsonl] [--nintendo evidence.json] [--out findings.json]
// Snapshot rows need the public catalogue columns. Evidence files hold
// previously collected first-party observations. Collection stays separate.
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { scanIdentities, summarise } from './lib/catalogue-identity-scan.mjs';

const { values } = parseArgs({ options: { games: { type: 'string' }, at: { type: 'string' }, steam: { type: 'string' },
  nintendo: { type: 'string' }, out: { type: 'string' } } });
if (!values.games || !values.at) throw Error('Usage: --games <files> --at <ISO time>');
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const games = values.games.split(',').flatMap(file => { const body = json(file); return Array.isArray(body) ? body : body.data; });
const steam = new Map(values.steam ? readFileSync(values.steam, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
  .filter(row => row.ok && row.steam_appid === row.app).map(row => [row.app, row]) : []);
// Only a definite 404 proves that Nintendo has no listing under the exact name.
const sold = ([status]) => status === 200 ? true : status === 404 ? false : null;
const nintendo = new Map(values.nintendo ? json(values.nintendo).map(row => {
  const second = sold(row.s2), edition = sold(row.s2ed);
  return [row.id, { switch1: sold(row.s1), switch2: second || edition || (second === null || edition === null ? null : false) }];
}) : []);
const findings = scanIdentities(games, { at: values.at, steam, nintendo });
if (values.out) writeFileSync(values.out, JSON.stringify(findings, null, 1));
console.log(JSON.stringify({ games: games.length, steamEvidence: steam.size, nintendoEvidence: nintendo.size, summary: summarise(findings) }, null, 1));
