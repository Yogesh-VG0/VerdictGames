// A lease miss belongs to neither successes nor attempted provider failures.
// Preserve successful rows even if other identities require a retry.
export function enrichmentOutcome(data, rotation, budget) {
  const {total, refreshed, failed, budgetDeferred, coverage:c} = data;
  if (![total, refreshed, failed, budgetDeferred, c.locked, c.exceptions, c.deferred,
    c.priority, c.rotating, c.compactSuccess, c.fullSuccess].every(n => Number.isSafeInteger(n) && n >= 0) ||
    total + budgetDeferred !== c.priority + c.rotating ||
    total !== refreshed + failed + c.locked ||
    failed !== c.deferred + c.exceptions ||
    refreshed !== c.compactSuccess + c.fullSuccess) throw Error('Inconsistent enrichment receipt');
  if (c.exceptions || (failed && !refreshed) || rotation?.unavailable) return 'error';
  if (failed || c.locked || budgetDeferred || rotation?.deferred || budget?.budget_exhausted?.length) return 'deferred';
  return 'success';
}
