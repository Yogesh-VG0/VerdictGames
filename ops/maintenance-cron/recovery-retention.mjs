const day = 86400000;
const firstRun = 52392944221;

// Both the independent dispatcher and the runner evaluate their own
// GitHub readback. Only the runner can reserve or read a new snapshot.
export function retentionExpired(successful, checkpoints, attempts, now) {
  if (!Number.isSafeInteger(now) || !Array.isArray(successful) || !successful.length) return false;
  if (!successful.every(run => run?.head_branch === 'main' && run.status === 'completed' &&
      run.conclusion === 'success' && Number.isSafeInteger(run.id) && run.id >= firstRun &&
      Date.parse(run.updated_at) <= now - 7 * day)) return false;
  for (const [page, name, age] of [[checkpoints, 'sealed-source-v1', 7],
    [attempts, 'catalogue-rebuild-reservation-v1', 31]]) {
    if (!Array.isArray(page?.artifacts) || page.total_count !== page.artifacts.length ||
        !page.artifacts.every(record => record?.name === name &&
          Date.parse(record.created_at) <= now - age * day &&
          (page !== checkpoints || record.expired === true))) return false;
  }
  return true;
}
