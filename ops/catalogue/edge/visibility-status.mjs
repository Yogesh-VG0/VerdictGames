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

const ledgerEndpoint = 'https://verdictgames-withdrawal-ledger-rehearsal.yogeshvadivel456.workers.dev/internal/visibility';
const reject = () => new Response(null,{status:404,headers:{'Cache-Control':'private, no-store'}});

export async function visibilityStatus(request,env) {
  const url = new URL(request.url);
  return url.pathname==='/internal/visibility' && !url.search ? httpCheck(request,env) : reject();
}

function httpCheck(request,env) {
  const h = request.headers;
  if (request.method!=='POST' || h.has('transfer-encoding') ||
      (h.has('content-length') && h.get('content-length')!=='0')) return reject();
  return check(env,h.get('authorization'),h.get('X-Visibility-Challenge'),request);
}

// Module-local transport for the named service binding. Only accept the
// bodyless options built by catalogueAdmission. No public route calls this.
export function boundVisibilityStatus(endpoint,init,env) {
  const h=init?.headers;
  if (endpoint!==ledgerEndpoint || init?.method!=='POST' || init.redirect!=='manual' ||
      init.body!=null || !init.signal || init.signal.aborted || !h ||
      !Object.hasOwn(h,'Authorization') || !Object.hasOwn(h,'X-Visibility-Challenge') ||
      Object.keys(h).length!==2) return reject();
  return check(env,h.Authorization,h['X-Visibility-Challenge']);
}

async function check(env,auth,challenge,request) {
  const token = env.VERDICT_VISIBILITY_ACCESS;
  if (typeof auth!=='string' || typeof challenge!=='string' || typeof token!=='string' ||
      !/^[a-f0-9]{64}$/.test(token) || !/^Bearer [a-f0-9]{64}$/.test(auth) ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(challenge) ||
      !timingSafeEqual(Buffer.from(auth),Buffer.from('Bearer '+token))) return reject();
  try {
    // workerd exposes even an empty POST as a stream. Require a known
    // zero length and immediate EOF before touching the primary database.
    if (request?.body && (request.headers.get('content-length')!=='0' ||
        !(await request.body.getReader().read()).done)) return reject();
    const row = await env.VISIBILITY.withSession('first-primary').prepare(statusQuery).first();
    if (!row || !Number.isSafeInteger(row.epoch) || row.epoch<0) return reject();
    const digest = exclusions(row.denied);
    if (!digest) return reject();
    return new Response(null,{status:204,headers:{
      'Cache-Control':'private, no-store','X-Visibility-Challenge':challenge,
      'X-Visibility-Epoch':String(row.epoch),'X-Visibility-Exclusions':digest,
    }});
  } catch { return reject(); }
}

// Dedicated entry point with only the visibility database and a read credential.
const ledger = {
  fetch(request,env) {
    return request.url===ledgerEndpoint ? httpCheck(request,env) : reject();
  },
};
export default ledger;
