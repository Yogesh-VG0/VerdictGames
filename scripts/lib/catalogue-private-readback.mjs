// Internal service binding only. The caller receives no document bytes and
// cannot supply an origin, request headers, path, session or admission result.
export async function readPrivateDocument(worker, env, ctx, expected, family, now = Date.now) {
  if (!['game', 'developers'].includes(family)) throw Error('Unknown family');
  const { generation, deployment, expires } = expected;
  checkRelease(env, expected, now);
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

function checkRelease(env, { generation, client, expires }, now) {
  if (!env.LEDGER || !env.VERDICT_VISIBILITY_ACCESS || env.ACTIVE_GENERATION !== generation ||
      env.FLIGHT_GENERATION !== generation || env.PUBLIC_GENERATION !== generation ||
      env.CLIENT_SHA256 !== client || now() >= expires) throw Error('Unavailable generation');
}

// HEAD travels through the same byte-length and SHA-256 checks as GET.
// The RPC accepts a batch number only, never a path or a host.
export async function readBrowserBatch(worker, env, ctx, expected, files, batch, now = Date.now) {
  checkRelease(env, expected, now);
  const names = Object.keys(files).sort();
  if (!Number.isSafeInteger(batch) || batch < 0 || batch * 3 >= names.length)
    throw Error('Invalid asset batch');
  const entries = await Promise.all(names.slice(batch * 3, batch * 3 + 3).map(async name => {
    const [digest, length] = files[name];
    const request = new Request('https://www.verdict.games/vg-catalogue/_next/static/' + name,
      { method: 'HEAD', redirect: 'manual' });
    const response = await worker.fetch(request, { ...env, PRIVATE_READBACK: true }, ctx);
    const h = response.headers;
    if (response.status !== 200 || response.body || h.get('content-length') !== String(length) ||
        h.has('location') || h.has('set-cookie') || h.has('content-encoding') || h.has('x-vercel-id') ||
        h.get('x-content-type-options') !== 'nosniff' ||
        h.get('cache-control') !== 'public, max-age=31536000, immutable')
      throw Error('Browser asset unavailable');
    return [name, digest, length, h.get('content-type')];
  }));
  checkRelease(env, expected, now);
  return { generation: expected.generation, batch, entries, count: names.length };
}

export async function readHistoryCheck(worker, env, ctx, expected, mode, now = Date.now) {
  checkRelease(env, expected, now);
  if (!['current','session','prior','offline'].includes(mode)) throw Error('Unknown transition');
  const generation = expected.generation;
  const archived = mode === 'prior' ? (generation[0] === '0' ? '1' : '0') + generation.slice(1) : generation;
  const nonce = crypto.randomUUID();
  const req = new Request('https://www.verdict.games/game/portal-2', {
    method: 'HEAD', redirect: 'manual', headers: {
      'x-verdict-history': nonce, 'x-verdict-pilot-generation': archived,
      'sec-fetch-site': 'same-origin', ...(mode === 'session' && { cookie: 'session=probe' }),
    },
  });
  // Isolate the failure to this invocation. Never modify the real ledger.
  const response = await worker.fetch(req, { ...env, PRIVATE_READBACK: true,
    ...(mode === 'offline' && { LEDGER: null }) }, ctx);
  const h = response.headers;
  const status = mode === 'offline' ? 503 : mode === 'current' ? 204 : 409;
  if (response.status !== status || response.body || h.get('cache-control') !== 'private, no-store' ||
      h.has('location') || h.has('set-cookie') || h.has('x-vercel-id') ||
      h.get('x-verdict-history') !== (status === 503 ? null : nonce) ||
      h.get('x-verdict-reload') !== (status === 409 ? archived : null) ||
      h.get('x-verdict-pilot-generation') !== (status === 204 ? generation : null))
    throw Error('Unsafe history transition');
  checkRelease(env, expected, now);
  return { mode, status, generation, revision: h.get('x-verdict-revision') };
}
