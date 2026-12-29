const allowed = /^(connect|isolation|game|developers|inventory|history-(?:result-)?(?:current|session|prior|offline)|assets-(?:result-)?[0-9]{1,3}|asset-bytes|binding-(?:missing|current|game|developers)|hydration|receipt)$/;

export function probeFailure(error) {
  let last = 'startup';
  for (const line of String(error.stdout ?? '').split(/\r?\n/)) {
    if (line.startsWith('probe-step ') && allowed.test(line.slice(11))) last = line.slice(11);
  }
  const stderr = String(error.stderr ?? '');
  const reason = error.code === 'ETIMEDOUT' ? 'timeout' :
    stderr.includes('does not implement') ? 'binding-unavailable' :
    stderr.includes('ERR_ASSERTION') ? 'mismatch' : 'failed';
  return last+' '+reason;
}

// The control plane can show the new version before every receipt RPC
// resolves its named entrypoint. Reconnect once, without another write or
// partial receipt. Never retry a response, timeout, or failed assertion.
export async function readCandidate({read, confirm, wait}) {
  try {
    return await read();
  } catch (error) {
    if (String(error.stderr ?? '').includes('ERR_ASSERTION') ||
        !/^(game|developers|history-current) binding-unavailable$/.test(probeFailure(error))) throw error;
    await wait(12000);
    await confirm();
    console.info('Reconnecting to verified receipt binding after unavailable method');
    return read();
  }
}
