import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { discoveryBrowseQuery } from '../edge/discovery-browse.mjs';
import { chartBlockSchema, packChartBlocks, packedDiscoveryQuery } from './packed-chart-blocks.mjs';

test('compact postings reject invalid and conflicting keys', () => {
  const valid = ['chart','hidden-gems',12,'a'];
  assert.throws(() => packChartBlocks([valid, [...valid.slice(0,3),'b']]), /Duplicate/);
  for (const invalid of [['chart','x',0,'a'], ['genre','x',1,'a'], ['chart','\ud800',1,'a']])
    assert.throws(() => packChartBlocks([invalid]), /Invalid/);
});

test('packed chart queries preserve sparse cursors, intersections and absolute ranks after withdrawals', () => {
  using db = new DatabaseSync(':memory:');
  db.exec(chartBlockSchema);
  db.exec(`CREATE TABLE game(id TEXT PRIMARY KEY,rank INTEGER,facets TEXT,card TEXT,publisher_key TEXT);
    CREATE TABLE facet(kind TEXT,key TEXT,rank INTEGER,game_id TEXT,PRIMARY KEY(kind,key,rank)) WITHOUT ROWID;
    CREATE TABLE browse_release(slot INTEGER,generation TEXT,modes TEXT);
    INSERT INTO browse_release VALUES (1,'generation','{}')`);
  const game = db.prepare('INSERT INTO game VALUES(?,?,?,?,?)');
  const insert = db.prepare('INSERT INTO facet VALUES(?,?,?,?)');
  const chart = [];
  for (let i=1; i<=285; i++) {
    const id = 'g'+i;
    game.run(id,300-i,'{"year":["2020"]}', JSON.stringify({verdict_score: i%100}), 'publisher');
    if (i%3) insert.run('genre','action',300-i,id);
    if (i%4) insert.run('platform','pc',300-i,id);
    if (i%5) insert.run('min-reviews','100',300-i,id);
    for (const key of ['highest-rated','most-reviewed','hidden-gems','company-\ue000','company-\ud83d\ude80'])
      chart.push(['chart',key,3*i,id]);
    if (i<=250) chart.push(['chart','verdict-250',i,id]);
    if (i<=63) chart.push(['chart','a',i,id]);
  }
  const blocks = packChartBlocks(chart.reverse());
  assert.equal(blocks.length,Math.ceil((chart.length-250)/32));
  for (const row of chart) insert.run(...row);
  const put = db.prepare('INSERT INTO chart_block VALUES(?,?,?)');
  for (const row of blocks) put.run(...row);
  const identity = "json_object('id',g.id,'rank',hits.rank)";
  const compare = request => {
    const a = discoveryBrowseQuery(request,identity);
    const b = packedDiscoveryQuery(request,identity);
    assert.deepEqual(db.prepare(b.sql).get(...b.params),db.prepare(a.sql).get(...a.params));
    return b;
  };
  for (const key of [...new Set(chart.map(v=>v[1])), 'no-match']) {
    const filters = [['chart',key]];
    if (key === 'verdict-250') {
      for (let page=1; page<=14; page++) compare({filters,page,chart:key,denied:'["g1","g40","g241"]'});
      continue;
    }
    for (const rank of [0,1,3,6,45,188,189,190,191,192,383,555,825,855]) {
      const query = compare({filters,rank,chart:key});
      const plan = db.prepare('EXPLAIN QUERY PLAN '+query.sql).all(...query.params);
      assert.ok(plan.some(r=>r.detail.includes('SEARCH chart_block USING PRIMARY KEY')));
      compare({ filters: [...filters,['genre','action'],['platform','pc'],['min-reviews','100']],rank,chart:key,
        advanced:{minScore:45,fromYear:'2017',toYear:'2021'} });
    }
  }
  compare({filters:[['genre','action']],rank:0});
  const table = 'isolated_chart_' + 'e'.repeat(64);
  const req = {filters:[['chart','highest-rated']],rank:9};
  const expected = discoveryBrowseQuery(req, identity);
  db.exec('ALTER TABLE chart_block RENAME TO ' + table);
  const named = packedDiscoveryQuery(req, identity, table);
  assert.deepEqual(db.prepare(named.sql).get(...named.params),db.prepare(expected.sql).get(...expected.params));
  assert.throws(() => packedDiscoveryQuery(req, identity, table + '; DROP TABLE game'), /Invalid chart table/);
  assert.throws(() => packedDiscoveryQuery(req, identity, 'isolated_chart_123'), /Invalid chart table/);
});
