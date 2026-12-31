import { readPurchaserCounters } from '../../src/lib/external/collect-purchasers.mjs';
import { steamReviewSummaryForApp } from '../../src/lib/external/steam-review-summary.mjs';
import {createHash} from 'node:crypto';
import { isWithdrawn, catalogueIdentityPath } from '../../src/lib/catalogue-identity.mjs';

const id = '7ccd3c11-2d98-482d-a313-09827119f2fc';
const slug = 'age-of-empires-iii-definitive-edition';
const key = 'steam:purchasers:933110:v1';

async function admitted(tx) {
  await tx`SET LOCAL lock_timeout='250ms'`;
  await tx`SET LOCAL statement_timeout='1200ms'`;
  const owners = await tx`SELECT id,slug,is_adult FROM public.games WHERE steam_app_id=933110 FOR SHARE`;
  if (owners.length !== 1 || owners[0].id !== id || owners[0].slug !== slug || owners[0].is_adult !== false) return false;
  const claims = await tx`SELECT game_id FROM public.game_sources WHERE source_name='steam' AND source_game_id='933110' FOR SHARE`;
  if (claims.length !== 1 || claims[0].game_id !== id) return false;
  const held = await tx`SELECT 1 FROM catalogue_mutation.scoped_withdrawal WHERE game_id=${id}`;
  if (held.length) return false;
  await tx`SET LOCAL ROLE anon`;
  const visible = await tx`SELECT id FROM public.games WHERE id=${id} AND NOT is_adult`;
  await tx`RESET ROLE`;
  return visible.length === 1;
}

export async function refreshReference(sql, capacity, read=readPurchaserCounters) {
  const path = catalogueIdentityPath('/game/'+slug);
  if (!capacity() || !path || isWithdrawn(createHash('sha256').update(path).digest('hex'))) return 'deferred';
  if (!await sql.begin(admitted)) return 'blocked';
  if (!capacity()) return 'deferred';
  const value = steamReviewSummaryForApp(await read(933110),933110);
  if (!value?.total) throw Error('Invalid purchaser summary');
  return sql.begin(async tx => {
    if (!await admitted(tx)) return 'blocked';
    const written = await tx`INSERT INTO public.gx_cache AS s(feed_key,payload,fetched_at)
      VALUES (${key},${tx.json(value)},now())
      ON CONFLICT (feed_key) DO UPDATE SET payload=excluded.payload,fetched_at=excluded.fetched_at
      WHERE s.fetched_at < excluded.fetched_at RETURNING payload`;
    if (written.length !== 1 || !steamReviewSummaryForApp(written[0].payload,933110)
        || Object.keys(value).some(k => written[0].payload[k] !== value[k])) throw Error('Purchaser readback failed');
    return 'saved';
  });
}
