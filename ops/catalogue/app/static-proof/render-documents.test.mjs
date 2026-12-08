import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { inspectRenderedDocuments } from './render-documents.mjs';

test('rendered game documents must obtain the player observation after hydration', t => {
  const directory = mkdtempSync(join(tmpdir(), 'verdict-render-activity-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const root = join(directory, 'game');
  const runtime = join(directory, '_next', 'static');
  mkdirSync(root);
  mkdirSync(runtime, { recursive: true });
  writeFileSync(join(runtime, 'game.js'), '/* fixture runtime */');

  const inspect = body => {
    writeFileSync(join(root, 'fixture.html'), `<!doctype html>
      <link rel="canonical" href="https://www.verdict.games/game/fixture">
      <script src="/catalogue-runtime/_next/static/game.js"></script><main>${body}</main>`);
    return inspectRenderedDocuments(directory, ['game/fixture']);
  };
  assert.equal(Object.keys(inspect('<p>A game about keeping time.</p>')).length, 2);
  for (const leak of [
    '<span>Last Steam observation</span><span>1,500</span>',
    '<script type="application/json">{"currentPlayers":1500}</script>',
    String.raw`<script>self.__next_f.push([1,"{\"playersUpdatedAt\":\"2026-12-08T09:00Z\"}"])</script>`,
    'Active community with 1,500 concurrent players',
  ]) {
    assert.throws(() => inspect(leak), /embeds stale activity/);
  }
});
