import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GAME_BUILD_COLUMNS } from '../../src/lib/services/document-contract.ts';
import { restoreRenewal, stageScheduledRenewal } from './catalogue-schedule.mjs';
import { captureRenewal, stageRenewal } from './catalogue-renewal.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const sample = {
  ...Object.fromEntries(GAME_BUILD_COLUMNS.map(key => [key, null])),
  id: 'game-id', slug: 'example', title: 'Example', developer: 'Studio',
  is_adult: false, has_player_sample: false, cover_image: 'cover', release_status: 'CANCELLED',
};
const renderer = hash('renderer');
const inventory = [sample];
const session = (started, rows = inventory) => ({
  async unsafe(sql, args) {
    if (!args) return [{ role: 'anon', ro: 'on', isolation: 'repeatable read', bounded: true, rls: true, started }];
    const known = sql.includes('MATERIALIZED') ? JSON.parse(args.at(-1)) : {};
    const batch = rows.map(item => {
      const signature = hash(JSON.stringify(item));
      return { id: item.id, signature, item: known[item.id] === signature ? null : item };
    });
    if (sql.includes('string_agg')) return [{
      changes: batch.filter(x => x.item !== null),
      n: batch.length, last: rows.at(-1).id, digest: hash(batch.map(r => r.signature).join('')),
    }];
    return batch;
  },
});

test('bind renderer, time, full membership and content to each deployment', async () => {
  const time = (Date.now() - 10000) * 1000;
  const rows = [sample, { ...sample, id: 'z', slug: 'another', developer: 'No cover', cover_image: '' }];
  const options = { inventory: rows, renderer };
  const first = await captureRenewal(session(time, rows), options);
  assert.deepEqual(first.members, { studio: ['example'] });
  assert.equal(first.games.length, 2);
  const refresh = { ...options, baseline: first.baseline, pinnedDigest: first.baselineDigest };
  const later = session(time + 1000, rows);
  const next = await captureRenewal(later, refresh);
  assert.equal(next.reused, 2);
  assert.notEqual(next.input.deployment, first.input.deployment);
  assert.equal(next.input.deployment, (await captureRenewal(later, options)).input.deployment);
  const changed = await captureRenewal(session(time + 1000, [{ ...sample, title: 'Changed' }, rows[1]]), refresh);
  assert.equal(changed.reused, 1);
  assert.notEqual(changed.input.deployment, next.input.deployment);
  const other = await captureRenewal(later, { ...refresh, renderer: hash('different') });
  assert.notEqual(other.input.deployment, next.input.deployment);
  await assert.rejects(captureRenewal(session(time - 21600000000, rows), options), /capture time/);
  await assert.rejects(captureRenewal(later, { ...refresh, pinnedDigest: hash('wrong') }), /Untrusted/);
});

function render(root, deployment) {
  const routes = {};
  const flight = '2a:["$","component",null,{"slug":"studio","initialHub":{"gameCount":1,"games":[{"slug":"example"}]}}]';
  for (const path of ['/game/example', '/developers/studio']) {
    const prefix = '/' + path.split('/')[1];
    const base = join(root, 'server/app', path);
    const segmentPaths = ['/_tree', '/_head', '/_index', prefix, prefix + '/$d$slug', prefix + '/$d$slug/__PAGE__'];
    mkdirSync(base + '.segments' + prefix + '/$d$slug', { recursive: true });
    const html = '<html data-dpl-id="' + deployment + '"><link rel="canonical" href="https://www.verdict.games' +
      path + '"><a href="/game/example">game-id</a>' +
      ['title', 'image', 'url'].map(tag => '<meta property="og:' + tag + '">').join('');
    routes[path] = { htmlSize: html.length, initialRevalidateSeconds: 21600,
      srcRoute: prefix + '/[slug]', dataRoute: path + '.rsc' };
    writeFileSync(base + '.html', html);
    writeFileSync(base + '.rsc', prefix === '/game' ? sample.id : flight);
    writeFileSync(base + '.meta', JSON.stringify({ headers: { 'x-nextjs-prerender': '1' }, segmentPaths }));
    for (const seg of segmentPaths) writeFileSync(base + '.segments' + seg + '.segment.rsc', flight);
  }
  writeFileSync(join(root, 'prerender-manifest.json'), JSON.stringify({ routes }));
  mkdirSync(join(root, 'chunks'), { recursive: true });
  writeFileSync(join(root, 'chunks/a.js'), 'client');
  return { root, nextDir: root, inspectedPaths: Object.keys(routes), renderer,
    manifest: Buffer.from(JSON.stringify([['chunks/a.js', hash('client')]])),
    security: {
      'Content-Security-Policy': "default-src 'self'", 'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff', 'Strict-Transport-Security': 'max-age=300',
      'Referrer-Policy': 'no-referrer', 'Permissions-Policy': 'camera=()',
    } };
}

test('a second read gates atomic staging and never changes the prior release', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'catalogue-refresh-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let now = (Date.now() - 10000) * 1000;
  let inside = false, changed = false;
  const options = {
    inventory, renderer, withdrawn: () => false,
    bundle: o => ({ outputFiles: [{ text: o.stdin.contents }] }),
    async transaction(fn) {
      inside = true;
      try { return await fn(session(now += 1000, changed ? [{ ...sample, title: 'Changed' }] : inventory)); }
      finally { inside = false; }
    },
    render({ deployment }) {
      assert(!inside);
      return render(join(dir, deployment), deployment);
    },
  };
  const out = join(dir, 'first'), second = join(dir, 'second');
  const first = await stageRenewal(out, options);
  const receipt = readFileSync(join(out, 'receipt.json'));
  const refresh = { ...options, previous: first.current, baseline: first.baseline, pinnedDigest: first.baselineDigest };
  await assert.rejects(stageRenewal(second, { ...refresh, render(input) {
    changed = true;
    return options.render(input);
  } }), /changed after capture/);
  assert(!existsSync(second));
  changed = false;
  await assert.rejects(stageRenewal(second, { ...refresh, render(input) {
    input.data.fill(0);
    return options.render(input);
  } }), /sealed input changed/);
  await assert.rejects(stageRenewal(second, { ...refresh, minimumRemainingMs: 3600000,
    withdrawn: path => path === '/developers/studio', render() { assert.fail('withdrawn route rendered'); } }),
  /Withdrawn route/);
  const skipped = await stageRenewal(second, { ...refresh, minimumRemainingMs: 3600000,
    render() { assert.fail('unchanged capture rendered'); } });
  assert.deepEqual(skipped, { skipped: true, generation: first.receipt.generation,
    expires: first.receipt.expires, reused: 1 });
  assert(!existsSync(second));
  const next = await stageRenewal(second, { ...refresh, minimumRemainingMs: 21599999 });
  assert.equal(next.reused, 1);
  assert.equal(next.receipt.active, false);
  assert.equal(next.receipt.client.previous, first.current.checked.client);
  assert.notEqual(next.receipt.deployment, first.receipt.deployment);
  assert.deepEqual(readFileSync(join(out, 'receipt.json')), receipt);
  await assert.rejects(stageRenewal(out, options), /already exists/);
});

test('resume a pinned private snapshot after the renderer exits and check both retained graphs', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'catalogue-schedule-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const one = join(dir, 'one'), two = join(dir, 'two'), three = join(dir, 'three');
  let now = (Date.now() - 30000) * 1000, rows = inventory, renders = 0;
  const options = {
    inventory, renderer, withdrawn: () => false, minimumRemainingMs: 3600000,
    transaction: fn => fn(session(now += 1000, rows)),
    bundle: o => ({ outputFiles: [{ text: o.stdin.contents }] }),
    render({ deployment }) {
      const build = render(join(dir, deployment), deployment);
      const path = 'chunks/' + (++renders) + '.js';
      writeFileSync(join(build.root, path), deployment);
      build.manifest = Buffer.from(JSON.stringify([[path, hash(deployment)]]));
      return build;
    },
  };
  const first = await stageScheduledRenewal(one, options);
  assert.equal(first.receipt.active, false);
  const prior = { directory: one, pin: first.pin };
  const original = restoreRenewal(one, prior.pin);
  rmSync(join(dir, first.receipt.deployment), { recursive: true });
  assert(!existsSync(join(one, 'delivery', 'private.json')));
  assert.equal(readFileSync(join(original.previous.root, 'chunks/1.js'), 'utf8'), first.receipt.deployment);
  const skipped = await stageScheduledRenewal(two, { ...options, prior });
  assert.equal(skipped.pin, first.pin);
  assert.equal(skipped.expires, first.receipt.expires);
  assert.equal(skipped.skipped, true);
  assert(!existsSync(two));
  assert.equal(renders, 1);
  await assert.rejects(stageScheduledRenewal(join(one, 'bad'), { ...options, prior }), /siblings/);
  assert.throws(() => restoreRenewal(one, hash('other')), /Untrusted/);
  rows = [{ ...sample, title: 'Updated' }];
  const second = await stageScheduledRenewal(two, { ...options, prior });
  assert.notEqual(second.pin, first.pin);
  assert.equal(second.receipt.client.previous, first.receipt.client.current);
  assert.equal(second.receipt.client.files, 2);
  const next = restoreRenewal(two, second.pin);
  assert.equal(next.baseline.rows[0].item.title, 'Updated');
  assert.equal(original.baseline.rows[0].item.title, sample.title);
  assert.equal(readFileSync(join(next.previous.root, 'chunks/1.js'), 'utf8'), first.receipt.deployment);
  assert.equal(readFileSync(join(next.previous.root, 'chunks/2.js'), 'utf8'), second.receipt.deployment);
  const noRead = { ...options, transaction() { assert.fail('untrusted state reached database'); } };
  writeFileSync(join(next.previous.root, 'chunks/1.js'), 'changed');
  await assert.rejects(stageScheduledRenewal(three, { ...noRead, prior: { directory: two, pin: second.pin } }),
    /Delivery or revision changed/);
  const packs = join(one, 'delivery', 'packs');
  const pack = join(packs, readdirSync(packs)[0]);
  const before = readFileSync(pack);
  writeFileSync(pack, 'corrupt');
  await assert.rejects(stageScheduledRenewal(three, { ...noRead, prior }), /Pack content changed/);
  writeFileSync(pack, before);
  const worker = join(one, 'delivery', 'catalogue', 'index.mjs');
  writeFileSync(worker, 'different worker');
  await assert.rejects(stageScheduledRenewal(three, { ...noRead, prior }), /differs from receipt/);
  writeFileSync(join(one, 'private.json'), '{}');
  await assert.rejects(stageScheduledRenewal(three, { ...noRead, prior }), /Untrusted/);
  assert(!existsSync(three));
});
