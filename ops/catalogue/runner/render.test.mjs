import test from 'node:test';
import assert from 'node:assert/strict';
import { browserSettings } from './render.mjs';

test('renderer accepts only a matching anonymous public browser identity valid for the full release', () => {
  const ref = 'a'.repeat(20);
  const token = claims => 'eyJ0eXAifQ.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.signature';
  const good = { role: 'anon', ref, exp: 21601 };
  const settings = browserSettings(ref, token(good), 0);
  assert.deepEqual(Object.keys(settings).sort(), ['NEXT_PUBLIC_BROWSER_SUPABASE_ANON_KEY', 'NEXT_PUBLIC_BROWSER_SUPABASE_URL']);
  for (const change of [{ ref: 'b'.repeat(20) }, { role: 'service_role' }, { exp: 21599 }, { exp: null }]) {
    assert.throws(() => browserSettings(ref, token({ ...good, ...change }), 0));
  }
});
