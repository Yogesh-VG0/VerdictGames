import {test} from 'node:test';
import assert from 'node:assert/strict';

test('Android metadata extraction preserves breaks and decodes nested formatting',async()=>{
  const entry = import.meta.resolve('google-play-scraper');
  const {default: helpers} = await import(new URL('./lib/utils/mappingHelpers.js',entry));
  assert.equal(helpers.descriptionText('One<br>Two &amp; <b>Three</b>'), 'One\nTwo & Three');
  assert.equal(helpers.descriptionText(null),'');
  const {default: store} = await import('google-play-scraper');
  assert.equal(typeof store.app,'function');
});
