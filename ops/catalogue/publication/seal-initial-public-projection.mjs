import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { describeMigrationSnapshot, migrationDigest } from './reconcile-current-data.mjs';

/** Match a complete read-only bootstrap to a separately inspected source snapshot. */
export function sealInitialPublicProjection(pages, snapshot, anchor) {
  const { sourceProject, authority, before, checkpoint } = anchor;
  assert.match(sourceProject ?? '', /^[a-z0-9]{20}$/, 'Require the reviewed source project');
  assert.match(authority ?? '', /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/, 'Require the current authority identifier');
  assert.match(before ?? '', /^[1-9]\d{0,19}$/, 'Require the reviewed project-local cutoff');
  assert.deepEqual(describeMigrationSnapshot(snapshot), checkpoint, 'Independent source snapshot differs from its checkpoint');
  assert.ok(Array.isArray(pages) && pages.length > 0 && pages.length <= 20_001, 'No complete bounded source walk');

  const projection = { schemaVersion: 1, before, games: [], players: [], mobile: [] };
  let after = null;
  for (const [index, page] of pages.entries()) {
    assert.ok(page?.before === before && page.after === after && page.complete === (index === pages.length - 1),
      'Bootstrap pages do not form one complete source walk');
    assert.ok(page.complete ? page.cursor === after || (page.cursor && (!after || page.cursor > after))
      : page.cursor && (!after || page.cursor > after), 'Bootstrap cursor did not advance');
    for (const field of ['games', 'players', 'mobile']) assert.ok(Array.isArray(page[field]), 'Missing projected source data');
    assert.ok(page.games.length <= 100 && page.players.length <= 2000 && page.mobile.length <= 200, 'Bootstrap page exceeded its budget');
    let last = after;
    for (const game of page.games) {
      assert.ok(page.cursor && game.id <= page.cursor && (last === null || game.id > last), 'Visible game outside its source page');
      last = game.id;
    }
    const ids = new Set(page.games.map(game => game.id));
    assert.ok([...page.players, ...page.mobile].every(row => ids.has(row.game_id)), 'Projected dependent row has no visible game');
    for (const field of ['games', 'players', 'mobile']) projection[field].push(...page[field]);
    after = page.cursor;
  }

  const visible = new Map(snapshot.games.filter(game => game.visible).map(game => [game.id, game]));
  assert.ok(visible.size > 0 && projection.games.length === visible.size, 'Incomplete current visible inventory');
  const dependents = new Map(projection.games.map(game => [game.id, { players: [], mobile: [] }]));
  for (const row of projection.players) dependents.get(row.game_id).players.push(row);
  for (const row of projection.mobile) dependents.get(row.game_id).mobile.push(row);
  for (const game of projection.games) {
    const reference = visible.get(game.id);
    assert.ok(reference?.slug === game.slug && reference.metadataSha256 === migrationDigest(game)
      && reference.discoverySha256 === migrationDigest(dependents.get(game.id)), 'Source facts differ from independent current evidence');
  }

  const receipt = { sourceProject, authority, before, checkpoint, projectionDigest: migrationDigest(projection), publishable: false };
  return { projection, receipt };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [pagesPath, snapshotPath, anchorPath, anchorSha, output] = process.argv.slice(2);
  assert.ok(output && /^[a-f0-9]{64}$/.test(anchorSha ?? ''), 'Supply pages, current snapshot, reviewed source anchor, independent anchor hash and new output');
  const anchorBytes = readFileSync(anchorPath);
  assert.equal(createHash('sha256').update(anchorBytes).digest('hex'), anchorSha, 'Source anchor changed after review');
  const load = path => JSON.parse(readFileSync(path, 'utf8'));
  const result = sealInitialPublicProjection(load(pagesPath), load(snapshotPath), JSON.parse(anchorBytes));
  writeFileSync(output, JSON.stringify(result) + '\n', { flag: 'wx', mode: 0o600 });
}
