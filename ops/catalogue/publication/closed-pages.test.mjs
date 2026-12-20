import test from 'node:test';
import assert from 'node:assert/strict';
import {bridgeWindow,liveWindow} from './bridge-window.mjs';
import {coverageWindows} from './build-page-lanes.mjs';

test('the signed closed-page operation is distinct from a live operation and an expired certificate',()=>{
  const now=Date.parse('2026-12-21T00:15:00Z'),h=3600000;
  const pins={epoch:3,assetSha256:'1'.repeat(64),sourceControlsSha256:'2'.repeat(64),
    projectionSha256:'3'.repeat(64),sitemapSha256:'4'.repeat(64)};
  const candidate={from:now,until:now+h,predecessorPages:now-h,closedPages:true,
    active:{...pins,expiresAt:now+3*h},successor:{...pins,expiresAt:now+23*h},
    servingRollback:{tableGeneration:'b'.repeat(64),previousBridge:{}}};
  const pair={live:true,closedPages:true,pages:now-h,admission:now+3*h};
  assert.ok(liveWindow(candidate,pair,now));
  const {closedPages,...plain}=candidate;
  assert.equal(bridgeWindow(plain),false);
  assert.equal(liveWindow(candidate,{...pair,closedPages:undefined},now),false);
  for(const patch of [{closedPages:false},{predecessorPages:now+2*h},{from:now-2*h},
      {active:{...pins,expiresAt:now+h}},{successor:{...candidate.successor,epoch:4}}]){
    assert.equal(bridgeWindow({...candidate,...patch}),false);
  }
  const args={now,pages:now-h,expiresAt:now+23*h,upcoming:new Date(now).toISOString(),calendar:new Date(now).toISOString()};
  assert.throws(()=>coverageWindows(args));
  assert.ok(coverageWindows({...args,closedPages:true})[0].issued>now);
  assert.throws(()=>coverageWindows({...args,closedPages:true,pages:now+h}));
});
