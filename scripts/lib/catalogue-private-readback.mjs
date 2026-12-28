// Internal service binding only. The caller receives no document bytes and
// cannot supply an origin, request headers, path, session or admission result.
export async function readPrivateDocument(worker, env, ctx, expected, family, now = Date.now) {
  const { generation, client, deployment, expires } = expected;
  if (!['game', 'developers'].includes(family) || !env.LEDGER || !env.VERDICT_VISIBILITY_ACCESS ||
      env.ACTIVE_GENERATION !== generation || env.FLIGHT_GENERATION !== generation ||
      env.PUBLIC_GENERATION !== generation || env.CLIENT_SHA256 !== client || now() >= expires)
    throw Error('Unavailable generation');
  const path = family === 'game' ? '/game/portal-2' : '/developers/wooden-crow';
  const url = 'https://www.verdict.games' + path;
  // This internal caller consumes gzip itself. Never infer a visitor's
  // encoding from an untrusted header or override the public request.
  const req = new Request(url, { cf: { clientAcceptEncoding: 'gzip' },
    headers: { 'accept-encoding': 'gzip' }, redirect: 'manual' });
  const response = await worker.fetch(req, { ...env, PRIVATE_READBACK: true }, ctx);
  const h = response.headers;
  if (response.status !== 200 || !response.body || h.has('x-vercel-id') || h.has('set-cookie') ||
      h.has('location') || h.has('x-robots-tag') || h.get('content-encoding') !== 'gzip' ||
      h.get('server-timing') !== 'verdict-pilot;desc="' + generation + '"' ||
      h.get('x-nextjs-deployment-id') !== deployment || h.get('cache-control') !== 'private, no-store' ||
      h.get('content-type') !== 'text/html; charset=utf-8') {
    await response.body?.cancel();
    throw Error('Wrong serving system or invalid response');
  }
  const stream = response.body.pipeThrough(new DecompressionStream('gzip')).getReader();
  let length = 0;
  const chunks = [];
  try {
    for (;;) {
      const { done, value } = await stream.read();
      if (done) break;
      length += value.length;
      if (length > 2000000) throw Error('Oversized document');
      chunks.push(value);
    }
  } finally {
    await stream.cancel();
  }
  const html = await new Blob(chunks).text();
  if (!html.includes('data-dpl-id="' + deployment + '"') || !html.includes('href="' + url + '"') ||
      !html.includes('/vg-catalogue/_next/static/') || !html.includes('</html>') || now() >= expires)
    throw Error('Incomplete document');
  return { generation, path, deployment, length, expires };
}
