import { completeStudioRoutes, verifyStudioDocument } from './complete-studio-routes.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
const game = (slug, developer) => ({ id:slug, slug, developer, title:slug, is_adult:false, cover_image:'cover' });
const a = game('first','Test & Examples');
const b = game('second','Test and Examples');
const c = game('third','Other Example');
test('a missing alias or excluded row keeps the entire affected hub dynamic', () => {
  const rows = [b,c,a];
  assert.deepEqual(completeStudioRoutes(rows, rows).members['test-and-examples'], ['first','second']);
  assert.deepEqual(completeStudioRoutes(rows, [a,c]).studios, ['other-example']);
  assert.deepEqual(completeStudioRoutes([{...b,is_adult:true},c,a],rows).studios, ['other-example']);
  assert.deepEqual(completeStudioRoutes([{...c,cover_image:null}],[c]).studios, []);
  assert.deepEqual(completeStudioRoutes([game('example','Iron Gate Studio')],[game('example','Iron Gate Studio')]).studios, []);
});
test('reject ambiguous or missing source identities', () => {
  for (const input of [[[a,a],[a]],[[a,c],[b]],[[a,c],[a,a]],[[a],[{...a,slug:'other'}]]]) {
    assert.throws(() => completeStudioRoutes(...input));
  }
});


test('a 200 document cannot omit titles or carry a mismatched navigation payload', () => {
  const html = '<a href="/game/first"></a><a href="/game/second"></a>';
  const flight = '2a:' + JSON.stringify(['$', 'component', null, {
    slug: 'example', initialHub: {gameCount: 2, games: [{slug:'first'}, {slug:'second'}]},
  }]);
  const inspect = (markup, data) => verifyStudioDocument('example', ['second','first'], markup, data);
  inspect(html, flight);
  const segment = '3:' + JSON.stringify([['children', {s:'__PAGE__',d:{
    r:['$', '$4', 'c', {children:[JSON.parse(flight.slice(3))]}],
  }}]]);
  inspect(html, segment);
  assert.throws(() => inspect(html,segment.replace('first','wrong')));
  assert.throws(() => inspect('',flight));
  assert.throws(() => inspect(html,flight.replace('second','first')));
  assert.throws(() => inspect(html,flight.replace('example','another')));
  assert.throws(() => inspect(html,flight + '\n' + flight));
});
