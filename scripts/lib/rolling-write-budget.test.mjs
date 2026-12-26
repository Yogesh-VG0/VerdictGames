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
  assert.deepEqual(budget({...config,samples}).windows.map(w => w.minimumDailyWrites),[1200,0,0]);
  assert.equal(budget({...config,samples:samples.slice(0,2)}).windows[1].status,'unmeasured');
});

test('accept local dashboard offsets and reject unspecified time zones', () => {
  const withTime = at => budget({...config, samples:[{...sample(0,100),at}]});
  assert.equal(withTime('2026-12-26T21:18:00+05:30').remaining,199900);
  assert.throws(() => withTime('2026-12-26T21:18:00'));
});
