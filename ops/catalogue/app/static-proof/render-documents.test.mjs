import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { inspectRenderedDocuments, validateDocumentInput, validateSealedCatalogueInput } from './render-documents.mjs';
import { migrationDigest } from '../../publication/reconcile-current-data.mjs';

test('rendered game documents must obtain the player observation after hydration', t => {
  const directory = mkdtempSync(join(tmpdir(), 'verdict-render-activity-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const root = join(directory, 'game');
  const runtime = join(directory, '_next', 'static');
  mkdirSync(root);
  mkdirSync(runtime, { recursive: true });
  writeFileSync(join(runtime, 'game.js'), '/* fixture runtime */');

  const inspect = (body, credit = '<footer>Made by <a href="https://yogeshv.me">Yogesh Vadivel</a></footer>') => {
    writeFileSync(join(root, 'fixture.html'), `<!doctype html>
      <link rel="canonical" href="https://www.verdict.games/game/fixture">
      <script src="/catalogue-runtime/_next/static/game.js"></script><main>${body}</main>${credit}`);
    return inspectRenderedDocuments(directory, ['game/fixture']);
  };
  assert.equal(Object.keys(inspect('<p>A game about keeping time.</p>')).length, 2);
  assert.throws(() => inspect('No credit', ''), /creator backlink/);
  const inspectComplete = () => inspectRenderedDocuments(directory, ['game/fixture'], 256, true);
  inspect('<a href="/developers/unpublished">Unknown</a>');
  assert.throws(inspectComplete, /Unpublished catalogue link/);
  inspect('<a href="/game/fixture?tab=reviews">Known</a>');
  assert.doesNotThrow(inspectComplete);
  for (const leak of [
    '<span>Last Steam observation</span><span>1,500</span>',
    '<script type="application/json">{"currentPlayers":1500}</script>',
    String.raw`<script>self.__next_f.push([1,"{\"playersUpdatedAt\":\"2026-12-08T09:00Z\"}"])</script>`,
    'Active community with 1,500 concurrent players',
  ]) {
    assert.throws(() => inspect(leak), /embeds stale activity/);
  }
});

test('full rendering requires the exact reviewed input and complete certified game membership', () => {
  const games = Array.from({ length: 12 }, (_, index) => ({
    id: '00000000-0000-4000-8000-' + String(index).padStart(12, '0'),
    slug: 'fixture-game-' + index,
    title: 'Fixture Game ' + index,
    developer: 'Example Studio',
    cover_image: 'cover.png',
    genres: [],
    tags: [],
  }));
  const input = { games, gameSlugs: games.map(game => game.slug), developerSlugs: ['example-studio'] };
  const projection = { games, players: [], mobile: [] };
  const source = { kind: 'frozen-projection', complete: true, sealedAt: 5,
    controlsSha256: 'b'.repeat(64), projectionSha256: migrationDigest(projection) };
  const d1Receipt = { projectionDigest: source.projectionSha256,
    visibleIdentitySha256: migrationDigest(games.map(({ id, slug }) => [id, slug]).sort()) };
  const checked = (value, evidence, suppliedHash) => {
    const bytes = Buffer.from(JSON.stringify(value));
    return validateSealedCatalogueInput(bytes, suppliedHash ?? createHash('sha256').update(bytes).digest('hex'), evidence, 10);
  };
  const evidence = { source, d1Receipt, projection };
  assert.equal(checked(input, evidence).routes.length, 13);
  assert.throws(() => checked({ ...input, developerSlugs: [] }, evidence), /every eligible developer/);
  assert.throws(() => checked({ ...input, developerSlugs: ['other'] }, evidence), /absent/);
  assert.throws(() => validateDocumentInput(input), /bounded release cohort/);
  assert.throws(() => checked(input, { source, d1Receipt }, 'c'.repeat(64)), /reviewed digest/);
  assert.throws(() => checked(input, { source: { ...source, complete: false }, d1Receipt }), /sealed source/);
  assert.throws(() => checked(input, { source, d1Receipt: { ...d1Receipt, projectionDigest: 'c'.repeat(64) } }), /sealed source/);
  assert.throws(() => checked({ ...input, gameSlugs: input.gameSlugs.slice(1) }, { source, d1Receipt }), /every eligible game/);
  const replaced = [{ ...games[0], id: 'ca8201ac-f505-4ae4-bedb-c42d34556f69' }, ...games.slice(1)];
  assert.throws(() => checked({ ...input, games: replaced }, { source, d1Receipt }), /identity inventory/);
  assert.throws(() => checked({ ...input, games: [{ ...games[0], is_adult: true }, ...games.slice(1)] },
    { source, d1Receipt }), /ineligible game/);
  const altered = [{ ...games[0], title: 'Changed provider title' }, ...games.slice(1)];
  assert.throws(() => checked({ ...input, games: altered }, evidence), /rendered fields differ/);
  assert.throws(() => checked(input, { ...evidence, projection: { ...projection, games: altered } }), /outside the D1 receipt/);
});
