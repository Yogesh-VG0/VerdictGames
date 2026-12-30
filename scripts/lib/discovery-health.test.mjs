import { test } from 'node:test';
import assert from 'node:assert/strict';
import { discoveryAlerts } from './discovery-health.mjs';

test('failure, future, absent and stale saves alert independently of the last good copy', () => {
  const now=Date.now(), iso=new Date(now).toISOString();
  const run={conclusion:'success',created_at:iso};
  const times={details:iso,covers:iso,week:iso,events:iso};
  assert.deepEqual(discoveryAlerts(times,run,now),[]);
  assert.equal(discoveryAlerts(times,{...run,conclusion:'failure'},now).length,1);
  for (const key of Object.keys(times)) {
    for (const time of [null, new Date(now+1000).toISOString(),new Date(now-48*3600000-1).toISOString()])
      assert.deepEqual(discoveryAlerts({...times,[key]:time},run,now),['missing or stale discovery '+key]);
  }
});
