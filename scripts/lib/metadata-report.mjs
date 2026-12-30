import { importFields } from '../../src/lib/external/import-metadata.mjs';

const keys = [...importFields,'steam','igdb'];
// Job metadata is a private receipt. Keep the six field decisions in a
// fixed order, grouping equal observations so daily reads stay small.
export function metadataReport(receipts) {
  const groups = new Map();
  const mismatches = {};
  for (const {game,sources,mismatches:flags} of receipts) {
    const fields = importFields.map(field=>sources[field]);
    const review = keys.filter(key=>flags.includes(key));
    const key = JSON.stringify([fields,review]);
    if (!groups.has(key)) groups.set(key,{fields,review,games:[]});
    groups.get(key).games.push(game);
    for (const field of review) mismatches[field]=(mismatches[field] || 0)+1;
  }
  return {order:importFields,count:receipts.length,mismatches,observations:[...groups.values()]};
}

// Never copy provider values, names or IDs from a database receipt into CI.
export function dailyMetadataSummary(rows) {
  const totals = {};
  let observed=0;
  for (const row of rows) {
    const report = row.metadata?.metadataReport;
    if (!Number.isSafeInteger(report?.count) || report.count<0 || report.count>124) continue;
    observed+=report.count;
    for (const key of keys) {
      const n=report.mismatches?.[key];
      if (Number.isSafeInteger(n) && n>0 && n<=report.count) totals[key]=(totals[key] || 0)+n;
    }
  }
  const details=Object.entries(totals).map(([key,n])=>key+' '+n);
  return !observed ? 'No field comparison receipts in this window.' :
    observed+' refresh observations. '+(details.length ? 'Mismatches requiring review by field - '+details.join(', ')+'.' : 'No mismatches reported in those observations.');
}
