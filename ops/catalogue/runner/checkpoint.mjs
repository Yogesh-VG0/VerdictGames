import { createHash } from 'node:crypto';
import { recoverySeed, restoreSource } from '../../../scripts/lib/catalogue-hosted-source.mjs';

const day = 86400000;
const runId = item => item.workflow_run?.id;
export function candidates(runs, artifacts, now) {
  const trusted = new Map(runs.filter(r => r.status === 'completed' && r.conclusion === 'success' &&
    r.head_branch === 'main' && /^[0-9a-f]{40}$/.test(r.head_sha) && Number.isSafeInteger(r.id)).map(r => [r.id, r.head_sha]));
  const result = artifacts.filter(a => a.name === 'sealed-source-v1' && a.expired === false &&
    a.workflow_run?.repository_id === 1171551215 && a.workflow_run.head_repository_id === 1171551215 &&
    a.workflow_run.head_branch === 'main' && trusted.has(runId(a)) &&
    trusted.get(runId(a)) === a.workflow_run.head_sha && Number.isSafeInteger(a.id) && a.id > 0 &&
    a.size_in_bytes > 28 && a.size_in_bytes <= 13000000 && /^sha256:[a-f0-9]{64}$/.test(a.digest) &&
    Date.parse(a.expires_at) > now && Date.parse(a.created_at) <= now && Date.parse(a.created_at) > now - 7 * day);
  return result.filter(a => result.filter(b => runId(a) === runId(b)).length === 1)
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

export function chooseSeed(items, secret, download, extract, now = Date.now()) {
  // At most three downloads. Prefer two recent runs and keep a separate
  // daily checkpoint as the final recovery option when one exists.
  const pinned = items.find(a => Date.parse(a.expires_at) - Date.parse(a.created_at) > 6 * day);
  const order = [...new Set([...items.slice(0, 2), ...(pinned ? [pinned] : []), ...items])].slice(0, 3);
  for (const item of order) {
    try {
      const zip = download(item);
      if (zip.length !== item.size_in_bytes ||
          'sha256:' + createHash('sha256').update(zip).digest('hex') !== item.digest) continue;
      const bytes = extract(zip);
      let recovery = false;
      try {
        restoreSource(bytes, secret, now);
      } catch {
        recoverySeed(bytes, secret, now);
        recovery = true;
      }
      return { bytes, recovery, run: runId(item),
        retention: item !== order[0] || recovery || !pinned || now - Date.parse(pinned.created_at) >= day ? 7 : 2 };
    } catch {
      // Network failure, incomplete ZIP, key or schema mismatch.
    }
  }
  throw Error('No authentic source checkpoint available');
}
