import { timingSafeEqual, createHash } from 'node:crypto';

// Mounted only on a reviewed, independent D1 binding. Never accept a query,
// a client-supplied epoch, catalogue content or an upstream URL.
export const statusQuery = `SELECT epoch,
  (SELECT json_group_array(game_id) FROM (SELECT game_id FROM visibility_denied_games ORDER BY game_id LIMIT 65)) denied
 FROM visibility_epoch WHERE slot=1
 AND NOT EXISTS(SELECT 1 FROM visibility_command WHERE source_revision IS NULL)
 AND NOT EXISTS(SELECT 1 FROM source_mutation_barrier WHERE outcome IS NULL)`;

export async function visibilityStatus(request,env) {
  const headers = new Headers({'Cache-Control':'private, no-store'});
  const reject = () => new Response(null,{status:404,headers});
  const token = env.VERDICT_VISIBILITY_ACCESS;
  const challenge = request.headers.get('X-Visibility-Challenge');
  const auth = request.headers.get('authorization') ?? '';
  const url = new URL(request.url);
  if (request.method!=='POST' || url.pathname!=='/internal/visibility' || url.search || request.body ||
      !/^[a-f0-9]{64}$/.test(token ?? '') || !/^Bearer [a-f0-9]{64}$/.test(auth) ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(challenge ?? '') ||
      !timingSafeEqual(Buffer.from(auth),Buffer.from('Bearer '+token))) return reject();
  try {
    const row = await env.VISIBILITY.prepare(statusQuery).first();
    if (!row || !Number.isSafeInteger(row.epoch) || row.epoch<0) return reject();
    const denied = JSON.parse(row.denied);
    if (!Array.isArray(denied) || denied.length>64 || !denied.every(id=>typeof id==='string')) return reject();
    headers.set('X-Visibility-Challenge',challenge);
    headers.set('X-Visibility-Epoch',String(row.epoch));
    headers.set('X-Visibility-Exclusions',createHash('sha256').update(JSON.stringify(denied.sort())).digest('hex'));
    return new Response(null,{status:204,headers});
  } catch { return reject(); }
}
