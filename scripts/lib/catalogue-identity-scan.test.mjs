import assert from 'node:assert/strict';
import test from 'node:test';
import { scanIdentities, summarise } from './catalogue-identity-scan.mjs';

const at = '2026-12-25T00:00:00Z';
const base = { rawg_id: null, igdb_id: null, steam_app_id: null, platforms: ['PC'], tags: [], developer: 'Studio', publisher: 'Label',
  release_date: '2024-05-01', release_status: null, steam_total_count: 0 };
const row = (id, title, extra = {}) => ({ ...base, id, slug: id, title, ...extra });
const app = (name, extra = {}) => ({ name, type: 'game', developers: ['Studio'], publishers: ['Label'], date: 'May 1, 2024', coming: false, ea: false, ...extra });
const states = (games, evidence = {}) => Object.fromEntries(scanIdentities(games, { at, ...evidence }).map(f => [f.kind + ':' + f.id, f.state]));

test('a shared app is confirmed only when its listing names one row', () => {
  const games = [row('one', 'Game', { steam_app_id: 5 }), row('two', 'Game Deluxe Edition', { steam_app_id: 5 })];
  assert.deepEqual(states(games), { 'shared-steam_app_id:one': 'ambiguous', 'shared-steam_app_id:two': 'ambiguous' });
  assert.deepEqual(states(games, { steam: new Map([[5, app('GAME™')]]) }),
    { 'shared-steam_app_id:one': 'legitimate', 'shared-steam_app_id:two': 'confirmed' });
  const fenced = [row('new', 'Counter-Strike 2', { slug: 'counter-strike-2', steam_app_id: 730 }),
    row('old', 'CS:GO', { slug: 'counter-strike-global-offensive', steam_app_id: 730 })];
  assert.ok(Object.values(states(fenced)).every(state => state === 'legitimate'));
});

test('year suffixes need the exact app and a different release year', () => {
  const steam = new Map([[5, app('Mixtape')]]);
  assert.equal(states([row('a', 'Mixtape (2025)', { steam_app_id: 5 })], { steam })['year-suffix:a'], 'confirmed');
  assert.equal(states([row('a', 'Mixtape (2025)')])['year-suffix:a'], 'ambiguous');
  assert.equal(states([row('a', 'Mixtape (2024)', { steam_app_id: 5 })], { steam })['year-suffix:a'], 'legitimate');
  assert.equal(states([row('a', 'Mixtape (2025)', { steam_app_id: 5 }), row('b', 'Mixtape')], { steam })['year-suffix:a'], 'legitimate');
});

test('demo entries cannot carry the commercial app', () => {
  const steam = new Map([[5, app('Game')], [6, app('Game Demo', { type: 'demo' })]]);
  assert.equal(states([row('a', 'Game (itch)', { steam_app_id: 5 })], { steam })['edition-app:a'], 'confirmed');
  assert.equal(states([row('a', 'Game Demo', { steam_app_id: 6 })], { steam })['edition-app:a'], 'legitimate');
});

test('developer roles separate a proven publisher from an unexplained name', () => {
  const steam = new Map([[5, app('Game', { developers: ['ConcernedApe'], publishers: ['Label Inc.'] })]]);
  const check = developer => states([row('a', 'Game', { steam_app_id: 5, developer })], { steam })['developer-role:a'];
  assert.equal(check('Label'), 'confirmed');
  assert.equal(check('Port Studio'), 'ambiguous');
  assert.equal(check('ConcernedApe LLC'), undefined);
});

test('early access and future dates use the store lifecycle, never elapsed time', () => {
  const tagged = { steam_app_id: 5, tags: ['Early Access'], release_date: '2020-01-01' };
  const read = (extra, evidence) => scanIdentities([row('a', 'Game', { ...tagged, ...extra })], { at, steam: new Map(evidence ? [[5, app('Game', evidence)]] : []) })
    .find(f => f.kind === 'early-access');
  assert.match(read({}, {}).detail, /^Full release 2024-05-01\. Stored/);
  assert.match(read({}, { ea: true }).detail, /^Still/);
  assert.equal(read({}, { date: 'Q3 2024' }).state, 'ambiguous');
  assert.equal(read({}, null), undefined);
  assert.equal(read({ release_status: 'released' }, {}), undefined);
  assert.equal(states([row('a', 'Game', { release_date: '2027-01-01', steam_total_count: 9 })])['future-release:a'], 'ambiguous');
});

test('Switch editions require a listing, and an unknown lookup proves nothing', () => {
  const game = row('a', 'Game', { platforms: ['Nintendo Switch'] });
  const read = listing => scanIdentities([game], { at, nintendo: new Map([['a', listing]]) })[0];
  assert.equal(read({ switch1: false, switch2: true }).detail, 'Switch 2 only');
  assert.equal(read({ switch1: null, switch2: true }).detail, 'Also sold for Switch 2');
  assert.equal(read({ switch1: true, switch2: false }).state, 'legitimate');
  assert.equal(read({ switch1: null, switch2: null }), undefined);
});

test('refuses undated or duplicate snapshots and counts every state', () => {
  assert.throws(() => scanIdentities([], { at: '' }), /audit time/);
  assert.throws(() => scanIdentities([row('a', 'A'), row('a', 'B')], { at }), /Duplicate/);
  assert.deepEqual(summarise([{ kind: 'x', state: 'confirmed' }]), { x: { confirmed: 1, legitimate: 0, ambiguous: 0 } });
});
