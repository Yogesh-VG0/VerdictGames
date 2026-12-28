import assert from 'node:assert/strict';
import test from 'node:test';
import { authorizeRebuild, verifyReservation } from './rebuild.mjs';
const now = Date.now();
const age = days => new Date(now - days * 86400000).toISOString();
const env = { GITHUB_REPOSITORY: 'Yogesh-VG0/VerdictGames', GITHUB_REF: 'refs/heads/main',
  GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT:'1', GITHUB_EVENT_NAME: 'schedule',
  SOURCE_SCHEDULE:'enabled', REBUILD_POLICY:'one-39mb-per-31-days', SOURCE_KEY:'a'.repeat(64) };
const success = { id:52403895298, updated_at:age(8), head_branch:'main', conclusion:'success',status:'completed' };
const page = (...artifacts) => ({ total_count:artifacts.length, artifacts });
const expired = { name:'sealed-source-v1', expired:true, created_at:age(8) };

test('rebuild only follows proven retention loss in an authorized unattended run', () => {
  const allow = (e, history = [success], items = page(expired), past = page()) =>
    authorizeRebuild(e,history,items,past,now);
  assert.equal(allow(env).limit,39000000);
  assert.equal(allow(env,[success],page()).activation,false);
  for (const change of [{REBUILD_POLICY:''},{GITHUB_EVENT_NAME:'workflow_dispatch'},{GITHUB_RUN_ATTEMPT:'2'},
    {GITHUB_REF:'refs/heads/other'},{SOURCE_SCHEDULE:'disabled'},{SOURCE_KEY:''}])
    assert.throws(() => allow({...env,...change}));
  assert.throws(() => allow(env,[]));
  assert.throws(() => allow(env,[{...success,updated_at:age(6)}]));
  assert.throws(() => allow(env,[success],{...page(),total_count:3}));
  assert.throws(() => allow(env,[success],page({...expired, expired:false})));
  const marker = {name:'catalogue-rebuild-reservation-v1',created_at:age(30)};
  assert.throws(() => allow(env,[success],page(),page(marker)));
  assert.equal(allow(env,[success],page(),page({...marker,created_at:age(32)})).limit,39000000);
});

test('reserve before reading, reject late, mismatched, overlapping or publication requests', () => {
  const record = authorizeRebuild(env,[success],page(),page(),now);
  const authorized = {...env,REBUILD_RECEIPT:'12'};
  verifyReservation(authorized,record,now);
  assert.throws(() => verifyReservation(env,record,now));
  assert.throws(() => verifyReservation(authorized,record,now+900001));
  for (const change of [{GITHUB_RUN_ID:'124'},{PRIVATE_STAGE:'true'},{BOOTSTRAP:'true'},{RENDER:'true'},
    {REHEARSE:'true'},{RUN_PRIVATE:'true'}]) assert.throws(() => verifyReservation({...authorized,...change},record,now));
});
