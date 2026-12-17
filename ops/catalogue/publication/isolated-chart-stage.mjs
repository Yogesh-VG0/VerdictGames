import assert from 'node:assert/strict';
import { chartBlockSchema, packChartBlocks } from '../database/packed-chart-blocks.mjs';
import { migrationDigest } from './reconcile-current-data.mjs';
import { readServingCataloguePlan } from './prepare-serving-catalogue.mjs';

const hash = /^[a-f0-9]{64}$/;

export function checkChartWindow(input, now, slot) {
  assert.deepEqual(Object.keys(input).sort(), ['chartBlocks','chartDay','from','plan','stage','until']);
  assert.ok([input.chartBlocks,input.stage,input.plan].every(s => typeof s === 'string' && hash.test(s)));
  assert.ok(Number.isSafeInteger(input.from) && Number.isSafeInteger(input.until) &&
    input.until > input.from && input.until - input.from <= (slot ? 24 : 1) * 3600000);
  if (slot) {
    const time = Date.parse(slot);
    if (!(time >= input.from && time < input.until && time % 86400000 >= 1800000)) return false;
  }
  return now >= input.from && now + 120000 < input.until;
}

export function chartStage(plan) {
  const { stage, chartDay, counts } = readServingCataloguePlan(plan);
  assert.ok(hash.test(stage) && chartDay);
  const rows = [];
  let facets = 0;
  for (const [i,batch] of plan.batches.entries()) {
    assert.equal(migrationDigest(batch), plan.batchesSha256[i]);
    for (const [table,values] of batch) if (table === 'facet') {
      facets++;
      if (values[0] === 'chart' && !/^verdict-250(?:-|$)/.test(values[1])) rows.push(values);
    }
  }
  assert.equal(facets, counts.facet);
  const blocks = packChartBlocks(rows);
  assert.ok(blocks.length > 0 && blocks.length <= 1500);
  const binding = { stage, plan: plan.servingPlanSha256, chartDay };
  const digest = migrationDigest({ ...binding, chartBlockSchema, blocks });
  return { ...binding, digest, blocks, postings: rows.length };
}

// The private table is identified by all source, plan, schema and payload bytes.
// No active table, previous staging table or serving pointer is writable here.
export async function stageChartBlocks({ db, plan, input, hold, remaining, deadline, clock = Date.now }) {
  const candidate = chartStage(plan);
  const { blocks, digest, postings } = candidate;
  assert.ok(input.chartBlocks === digest && candidate.plan === input.plan &&
    candidate.stage === input.stage && candidate.chartDay === input.chartDay && deadline < input.until);
  const name = 'isolated_chart_' + digest;
  const schema = chartBlockSchema.replace('chart_block', name);
  const { installed, readPrefix } = chartReader(db, candidate);
  let staged = 0;
  const result = outcome => ({ outcome, digest, staged, total: blocks.length, postings });
  const write = async (statement, writes, step) => {
    if (clock() >= deadline || remaining() < 16000) return false;
    const batchSha256 = migrationDigest({ purpose:'isolated-chart-v1', digest, step });
    const permit = await hold({ batchSha256, writes });
    if (!permit) return false;
    assert.ok(permit.batchSha256 === batchSha256 && permit.rows === writes &&
      clock() < Math.min(deadline, permit.deadline));
    const [r] = await db.batch([statement]);
    assert.ok(r.success && Number.isSafeInteger(r.meta?.rows_written) &&
      r.meta.rows_written >= 0 && r.meta.rows_written <= writes, 'Unexpected chart metering');
    return true;
  };
  if (!await installed()) {
    if (!await write(db.prepare(schema,4096).bind(), 64, 'schema')) return result('quota-deferred');
    assert.ok(await installed());
  }
  staged = await readPrefix();
  // A single multi-value INSERT is atomic. A lost response is resolved by the
  // next prefix read, never by replacing a row or releasing a reservation.
  while (staged < blocks.length) {
    if (clock() >= deadline || remaining() < 16000) return result('checkpointed');
    let end = staged, bytes = 0;
    while (end < blocks.length && end < staged + 24) {
      const length = Buffer.byteLength(JSON.stringify(blocks[end]));
      if (bytes + length > 240000) break;
      bytes += length;
      end++;
    }
    assert.ok(end > staged);
    const group = blocks.slice(staged,end);
    const statement = db.prepare('INSERT INTO ' + name + ' VALUES ' + group.map(() => '(?,?,?)').join(','),256)
      .bind(...group.flat());
    if (!await write(statement, 2 * group.length, [staged,end])) return result('quota-deferred');
    staged = end;
  }
  assert.equal(await readPrefix(), blocks.length);
  return result('verified-isolated-chart');
}

function chartReader(db,{ digest, blocks }) {
  const name = 'isolated_chart_' + digest;
  const schema = chartBlockSchema.replace('chart_block', name);
  const installed = async () => {
    const row = await db.prepare("SELECT sql FROM sqlite_schema WHERE name=? LIMIT 1",4096).bind(name).first();
    if (!row) return false;
    assert.equal(row.sql, schema, 'Unexpected isolated chart schema');
    return true;
  };
  const readPrefix = async () => {
    let count = 0;
    for (;;) {
      const after = count ? blocks[count - 1].slice(0,2) : [];
      const where = count ? ' WHERE (last_key,last_rank) > (?,?)' : '';
      const { results } = await db.prepare('SELECT last_key,last_rank,entries FROM ' + name +
        where + ' ORDER BY last_key,last_rank LIMIT 32', 68).bind(...after).all();
      for (const row of results) {
        assert.ok(count < blocks.length);
        const [key,rank,entries] = blocks[count++];
        assert.ok(row.last_key === key && row.last_rank === rank && row.entries === entries,
          'Isolated chart readback differs');
      }
      if (results.length < 32) return count;
    }
  };

  return { installed, readPrefix };
}

// Preserve batch positions and physical keys. A compact digest must never
// compare equal to the unpacked plan, even for identical public results.
export function compactServingPlan(plan, expected) {
  const { digest, postings } = chartStage(plan);
  assert.equal(digest, expected, 'Chart binding differs');
  const { servingPlanSha256, batches: original, ...descriptor } = plan;
  const batches = original.map(batch => batch.filter(([table,row]) =>
    !(table === 'facet' && row[0] === 'chart' && !/^verdict-250(?:-|$)/.test(row[1]))));
  const layout = { ...descriptor, logicalPlan:servingPlanSha256, chartBlocks:digest,
    counts:{ ...descriptor.counts, facet:descriptor.counts.facet - postings },
    batchesSha256:batches.map(migrationDigest) };
  return { ...layout, batches, servingPlanSha256:migrationDigest(layout) };
}

export async function verifyChartBlocks(db, plan, expected) {
  const candidate = chartStage(plan);
  assert.equal(candidate.digest,expected,'Chart binding differs');
  const { installed, readPrefix } = chartReader(db,candidate);
  assert.ok(await installed(), 'Missing isolated chart');
  assert.equal(await readPrefix(),candidate.blocks.length,'Incomplete isolated chart');
  return candidate.digest;
}
