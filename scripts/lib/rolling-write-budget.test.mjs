import test from 'node:test';
import assert from 'node:assert/strict';
import { rollingWriteBudget as budget } from './rolling-write-budget.mjs';

const sample = (hour, writeUnits) => ({ meter: 'isr', at: new Date(hour*3600000).toISOString(), writeUnits });
const config = {meter:'isr', allowance:200000, reserve:10000, target:1500, samples:[sample(0,145844)]};

test('reserve holds for 30 days even without known expiries', () => {
  const result = budget(config);
  assert.equal(result.dailyBudget,1471);
  assert.equal(result.forecast.at(-1).aboveReserve,-844);
  assert.ok(result.windows.every(w => w.status === 'unmeasured'));
});
test('no borrowing before expiry or after exhaustion', () => {
  const inputs = {...config, samples:[sample(0,189000)], expiry:[90000]};
  assert.equal(budget(inputs).dailyBudget,1000);
  assert.equal(budget({...inputs,samples:[sample(0,195000)]}).dailyBudget,0);
});
test('missing Runtime billing cannot be filled by ISR or operation counts', () => {
  assert.equal(budget({...config,meter:'runtime',samples:[]}).status,'unmeasured');
  assert.throws(() => budget({...config,meter:'runtime'}));
  assert.throws(() => budget({...config,samples:[{...sample(0),count:200}]}));
  assert.throws(() => budget({...config,expiry:[146000]}));
  assert.throws(() => budget({...config,samples:[sample(2,1),sample(1,2)]}));
});
test('measure full windows only and keep net change distinct from gross writes', () => {
  const samples = [sample(0,900), sample(48,700), sample(66,300), sample(72,600)];
  assert.deepEqual(budget({...config,samples}).windows.map(w => w.minimumDailyWrites),[1200,300,100]);
  assert.equal(budget({...config,samples:samples.slice(0,2)}).windows[1].status,'unmeasured');
});

test('accept local dashboard offsets and reject unspecified time zones', () => {
  const withTime = at => budget({...config, samples:[{...sample(0,100),at}]});
  assert.equal(withTime('2026-12-26T21:18:00+05:30').remaining,199900);
  assert.throws(() => withTime('2026-12-26T21:18:00'));
});

test('short bursts trigger conservation without manufacturing six-hour evidence', () => {
  const result = units => budget({...config, samples:[sample(0,100), sample(0.75,100+units)]});
  assert.equal(result(374).status,'insufficient-history');
  assert.equal(result(375).status,'warning');
  assert.equal(result(1500).status,'critical');
  assert.equal(result(1500).burst,1500);
  assert.ok(result(1500).windows.every(w => w.status==='unmeasured'));
});
test('reserve and net growth trigger alerts independently of last hour', () => {
  const result = value => budget({...config,samples:[sample(0,100000),sample(24,value)]});
  assert.equal(result(100800).status,'within-net-budget');
  assert.equal(result(102000).status,'warning');
  assert.equal(result(130000).status,'critical');
  assert.equal(result(190000).status,'critical');
  assert.equal(result(190000).burst,null);
  assert.equal(result(99000).windows[1].minimumDailyWrites,0);
});

test('one-time capacity accounts for the tightest prefix before rollover', () => {
  const before = budget({...config, samples:[sample(0,186500)], expiry:[0,60000]});
  assert.equal(before.capacityAtTarget,500);
  assert.equal(before.sustainableCeiling,1750);
  const after = budget({...config, samples:[sample(0,186500),sample(1,188000)],expiry:[0,60000]});
  assert.equal(after.capacityAtTarget,0);
  assert.equal(after.action,'hold-discretionary-deploys');
  assert.equal(after.dailyBudget,1000);
});

test('expiry cannot erase a prior burst or turn a partial interval into a daily rate', () => {
  const samples = [sample(0,5000),sample(1,5800),sample(2,3700),sample(3,4400),sample(4.5,4000)];
  const result = budget({...config,samples});
  assert.equal(result.burst,null);
  assert.equal(result.spentWithinSixHours,1500);
  assert.equal(result.status,'critical');
  assert.ok(result.windows.every(w => w.status === 'unmeasured'));
  const full = budget({...config,samples:[...samples,sample(24,4100)]});
  assert.equal(full.windows[1].net,-900);
  assert.equal(full.windows[1].minimumWrites,1600);
  assert.equal(full.spentWithinSixHours,null);
  assert.equal(full.status,'warning');
});

test('partial intervals outside each lookback cannot trigger the corresponding alarm', () => {
  const samples = [sample(0,0),sample(18,2000),sample(24,3700),sample(25.1,3800)];
  const result = budget({...config,samples});
  assert.equal(result.burst,null);
  assert.equal(result.spentWithinSixHours,100);
  assert.equal(result.spentWithinDay,1800);
  assert.deepEqual(result.risk,['observed-day-overrun']);
  assert.equal(result.windows[1].status,'unmeasured');
});

const coldFill = {
  metric: 'isr-write-units', inventory: { game: 8000, developers: 3000 },
  paths: [
    { path: '/game/first', writeUnits: 5 }, { path: '/game/second', writeUnits: 6 },
    { path: '/game/already-served', writeUnits: 0 }, { path: '/developers/example', writeUnits: 3 },
  ],
};

test('reserves routine spending and prices both route families independently', () => {
  const input = { ...config, target: 1000, coldFill };
  const r = budget(input);
  assert.equal(r.coldFill.modelledUnits, 53000);
  assert.equal(r.coldFill.capacityAtTarget, 14156);
  assert.equal(r.coldFill.shortfall, 38844);
  assert.equal(r.coldFill.dailyPathsIfOnlyCatalogue, 214);
  assert.equal(r.coldFill.additionalPathsAtSampleMix, 3033);
  assert.equal(r.action, budget({...input, coldFill:undefined}).action);
  assert.ok(!JSON.stringify(r).includes('/game/'));
});

test('early reserve pressure binds even if a large expiry follows', () => {
  const r = budget({ ...config, samples: [sample(0,188499)], expiry: [100000], coldFill });
  assert.equal(r.coldFill.capacityAtTarget,1);
  assert.equal(r.coldFill.additionalPathsAtSampleMix,0);
  assert.equal(r.coldFill.shortfall,52999);
});

test('rejects operation counts, runtime data, missing families, duplicates and unsafe arithmetic', () => {
  for (const input of [
    { ...coldFill, metric:'operations' }, { ...coldFill, paths:coldFill.paths.slice(0,3) },
    { ...coldFill, paths:[...coldFill.paths, coldFill.paths[0]] },
    { ...coldFill, paths:[...coldFill.paths, {path:'/game/a?sort=1', writeUnits:2}] },
    { ...coldFill, paths:[...coldFill.paths, {path:'/game/a', count:2}] },
    { ...coldFill, inventory:{game:2,developers:1} },
    { ...coldFill, inventory:{game:Number.MAX_SAFE_INTEGER, developers:1} },
  ]) assert.throws(() => budget({...config,coldFill:input}));
  assert.throws(() => budget({...config,meter:'runtime', samples:[{...sample(0,10),meter:'runtime'}], coldFill}));
});

test('a sample within reserve still cannot grant a release or override a burst', () => {
  const r=budget({...config, samples:[sample(0,100),sample(1,2100)],coldFill});
  assert.equal(r.coldFill.exceedsCapacity,false);
  assert.equal(r.action,'hold-discretionary-deploys');
});
