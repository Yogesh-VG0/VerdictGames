import assert from 'node:assert/strict';

// No script names or project filters. The daily request allowance is shared.
// Read only the account aggregate with an Analytics Read token.
export async function readWorkerRequests({ account, token, now = Date.now(), send = fetch }) {
  assert.match(account, /^[a-f0-9]{32}$/);
  assert.ok(token);
  const day = 86400000;
  const start = Math.floor(now / day) * day;
  const end = Math.floor(now / 60000) * 60000 - 5 * 60000;
  assert.ok(end > start);
  const iso = ms => new Date(ms).toISOString();
  const bucket = (from, to) =>
    'workersInvocationsAdaptive(limit:1,filter:{datetime_geq:"' + iso(from) +
    '",datetime_lt:"' + iso(to) + '"}){sum{requests}}';
  const query = 'query { viewer { accounts(filter:{accountTag:"' + account +
    '"}) { today:' + bucket(start, end) + ' previous:' + bucket(start - day, start) + ' } } }';
  const response = await send('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ query }),
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.ok(result.errors == null || (Array.isArray(result.errors) && !result.errors.length));
  const accounts = result.data.viewer.accounts;
  assert.equal(accounts.length, 1);
  const count = rows => {
    assert.equal(rows.length, 1);
    const n = rows[0].sum.requests;
    assert.ok(Number.isSafeInteger(n) && n >= 0);
    return n;
  };
  const used = count(accounts[0].today);
  const previous = count(accounts[0].previous);
  return { at: iso(end), until: iso(start + day), used, limit: 100000,
    perDay: Math.max(previous, used * day / (end - start)) };
}
