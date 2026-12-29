import assert from 'node:assert/strict';

const host = 'https://api.supabase.com';

export async function readEgress({ org, project, token, now = Date.now(), send = fetch }) {
  assert.match(org, /^[a-z0-9]{20}$/);
  assert.match(project, /^[a-z0-9]{20}$/);
  assert.ok(token);
  const get = async (url, authorized = false) => {
    const response = await send(url, {
      redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: authorized ? { authorization: 'Bearer ' + token } : {},
    });
    assert.equal(response.status, 200);
    return (await response.json()).data;
  };
  const catalog = await get(host + '/v2/public/usage-meter-catalog');
  const spec = catalog.find(m => m.id === 'egress' && m.type === 'usage_meter')?.attributes;
  assert.equal(spec?.display_unit, 'GB');
  assert.equal(spec.cycle_aggregation, 'sum');
  assert.ok(Number.isFinite(spec.display_divisor) && spec.display_divisor > 0);

  // Verdict's cycle starts on the 11th UTC. Use completed hours and allow for reporting lag.
  const hour = 3600000;
  const end = Math.floor(now / hour) * hour - 2 * hour;
  const t = new Date(end);
  const cycle = offset => Date.UTC(t.getUTCFullYear(),
    t.getUTCMonth() + offset - Number(t.getUTCDate() < 11), 11);
  const start = cycle(0);
  const until = cycle(1);
  assert.ok(end > start && until > now);
  const sample = async from => {
    const url = new URL('/v2/organizations/' + org + '/usage/meters/egress', host);
    url.search = new URLSearchParams({ project_refs: project, start_at: new Date(from).toISOString(),
      end_at: new Date(end).toISOString() });
    const result = await get(url, true);
    assert.equal(result.type, 'organization_usage_meter');
    assert.equal(result.id, 'egress');
    const a = result.attributes;
    assert.equal(Date.parse(a.start_at), from);
    assert.equal(Date.parse(a.end_at), end);
    assert.equal(a.aggregation, 'sum');
    assert.ok(Number.isFinite(a.summary.quantity) && a.summary.quantity >= 0);
    return a.summary.quantity / spec.display_divisor;
  };
  const used = await sample(start);
  const daily = await sample(end - 24 * hour);
  return { at: new Date(end).toISOString(), until: new Date(until).toISOString(),
    used, trailingDay: daily, perDay: Math.max(daily, used * 24 * hour / (end - start)), limit: 5 };
}
