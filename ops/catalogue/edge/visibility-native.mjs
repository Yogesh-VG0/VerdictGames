// HTTP-only Worker. Every admission reads the primary ledger and checks both barriers.
const encoder = new TextEncoder();
const endpoint = 'https://verdictgames-withdrawal-ledger-rehearsal.yogeshvadivel456.workers.dev/internal/visibility';
const deny = () => new Response(null, { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
const statusQuery = `SELECT epoch,
  (SELECT json_group_array(game_id) FROM (SELECT game_id FROM visibility_denied_games ORDER BY game_id LIMIT 65)) denied
 FROM visibility_epoch WHERE slot=1
 AND NOT EXISTS(SELECT 1 FROM visibility_command WHERE source_revision IS NULL)
 AND NOT EXISTS(SELECT 1 FROM source_mutation_barrier WHERE outcome IS NULL)`;

export default {
  async fetch(request, env) {
    const h = request.headers;
    if (request.method !== 'POST' || request.url !== endpoint ||
        h.has('transfer-encoding') || (h.has('content-length') && h.get('content-length') !== '0')) return deny();
    const challenge = h.get('X-Visibility-Challenge');
    const auth = h.get('authorization');
    const token = env.VERDICT_VISIBILITY_ACCESS;
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) ||
        !/^Bearer [a-f0-9]{64}$/.test(auth ?? '') ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(challenge ?? '')) return deny();
    try {
      // The protocol fixes both inputs at 71 ASCII bytes before comparison.
      if (!crypto.subtle.timingSafeEqual(encoder.encode(auth), encoder.encode('Bearer ' + token))) return deny();
      // workerd exposes even an empty POST as a stream. Require a known
      // zero length and immediate EOF before touching the primary database.
      if (request?.body && (request.headers.get('content-length')!=='0' ||
          !(await request.body.getReader().read()).done)) return deny();
      const row = await env.VISIBILITY.withSession('first-primary').prepare(statusQuery).first();
      if (!row || !Number.isSafeInteger(row.epoch) || row.epoch<0) return deny();
      const ids = JSON.parse(row.denied);
      if (!Array.isArray(ids) || ids.length > 64 || !ids.every(id => typeof id === 'string')) return deny();
      const hash = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(ids.sort())));
      const digest = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,'0')).join('');
      return new Response(null, { status: 204, headers: {
        'Cache-Control': 'private, no-store',
        'X-Visibility-Epoch': String(row.epoch),
        'X-Visibility-Challenge': challenge,
        'X-Visibility-Exclusions': digest,
      } });
    } catch { return deny(); }
  },
};
