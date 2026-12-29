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
