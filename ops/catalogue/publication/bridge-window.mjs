// A live handoff is a separate signed intent. It cannot become an expired
// restore by waiting, or be used for a new table, source or visibility epoch.
export function bridgeWindow(candidate) {
  const {active, successor, from, until, predecessorPages: pages} = candidate;
  const gap=Object.hasOwn(candidate,'closedPages');
  if (!Object.hasOwn(candidate, 'predecessorPages')) return !gap && active.expiresAt <= from;
  if(gap && !(candidate.closedPages===true && pages>0 && pages<=from && until+300000<active.expiresAt))
    return false;
  return [from, until, pages, active.expiresAt, successor.expiresAt].every(Number.isSafeInteger) &&
    from < until && until - from <= 3600000 && (gap || until + 300000 < pages) &&
    pages <= active.expiresAt && successor.expiresAt > active.expiresAt &&
    successor.expiresAt <= active.expiresAt + 7 * 86400000 &&
    /^[a-f0-9]{64}$/.test(candidate.servingRollback?.tableGeneration ?? '') &&
    !!candidate.servingRollback.previousBridge &&
    ['assetSha256','epoch','sourceControlsSha256','projectionSha256','sitemapSha256'].every(k => active[k] === successor[k]);
}

export function liveWindow(candidate, pair, now) {
  return pair?.live === true && pair.closedPages===candidate.closedPages && Number.isSafeInteger(pair.pages) && Object.hasOwn(candidate,"predecessorPages") && pair.pages === candidate.predecessorPages &&
    pair.admission === candidate.active.expiresAt && bridgeWindow(candidate) &&
    candidate.from <= now && now < candidate.until;
}
