import { timingSafeEqual, createHash } from 'node:crypto';

// Mounted only on a reviewed, independent D1 binding. Never accept a query,
// a client-supplied epoch, catalogue content or an upstream URL.
const statusQuery = `SELECT epoch,
  (SELECT json_group_array(game_id) FROM (SELECT game_id FROM visibility_denied_games ORDER BY game_id LIMIT 65)) denied
 FROM visibility_epoch WHERE slot=1
 AND NOT EXISTS(SELECT 1 FROM visibility_command WHERE source_revision IS NULL)
 AND NOT EXISTS(SELECT 1 FROM source_mutation_barrier WHERE outcome IS NULL)`;

// Memoize only the deterministic conversion of one validated D1 value.
// Each decision still requires the current primary row, including both barriers.
let previous;
function exclusions(raw) {
  if (typeof raw !== 'string') return null;
  if (previous?.raw === raw) return previous.digest;
  const denied = JSON.parse(raw);
  if (!Array.isArray(denied) || denied.length>64 || !denied.every(id=>typeof id==='string')) return null;
  const digest = createHash('sha256').update(JSON.stringify(denied.sort())).digest('hex');
  if (raw.length <= 4096) previous = {raw,digest};
  return digest;
}

export async function visibilityStatus(request,env) {
  return check(request,env,new URL(request.url));
}

async function check(request,env,url) {
  const headers = new Headers({'Cache-Control':'private, no-store'});
  const reject = () => new Response(null,{status:404,headers});
  const token = env.VERDICT_VISIBILITY_ACCESS;
  const challenge = request.headers.get('X-Visibility-Challenge');
  const auth = request.headers.get('authorization') ?? '';
  if (request.method!=='POST' || url.pathname!=='/internal/visibility' || url.search || request.headers.has('transfer-encoding') ||
      (request.headers.has('content-length') && request.headers.get('content-length')!=='0') ||
      !/^[a-f0-9]{64}$/.test(token ?? '') || !/^Bearer [a-f0-9]{64}$/.test(auth) ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(challenge ?? '') ||
      !timingSafeEqual(Buffer.from(auth),Buffer.from('Bearer '+token))) return reject();
  try {
    // workerd exposes even an empty POST as a stream. Require a known
    // zero length and immediate EOF before touching the primary database.
    if (request.body && (request.headers.get('content-length')!=='0' ||
        !(await request.body.getReader().read()).done)) return reject();
    const row = await env.VISIBILITY.withSession('first-primary').prepare(statusQuery).first();
    if (!row || !Number.isSafeInteger(row.epoch) || row.epoch<0) return reject();
    const digest = exclusions(row.denied);
    if (!digest) return reject();
    headers.set('X-Visibility-Challenge',challenge);
    headers.set('X-Visibility-Epoch',String(row.epoch));
    headers.set('X-Visibility-Exclusions',digest);
    return new Response(null,{status:204,headers});
  } catch { return reject(); }
}

// Dedicated entry point with only the visibility database and a read credential.
const ledger = {
  fetch(request,env) {
    const url = new URL(request.url);
    if (url.origin !== 'https://verdictgames-withdrawal-ledger-rehearsal.yogeshvadivel456.workers.dev') {
      return new Response(null,{status:404,headers:{'Cache-Control':'private, no-store'}});
    }
    return check(request,env,url);
  },
};
export default ledger;
