// The workflow already passes this owner-controlled variable to the pinned writer.
export const storefrontOperator = '10f15f968af22bb2131bd7d1c166a7c5a86e1e6a4e2065077c055376f1cd37fc';
const legacy = 'igdb-steam-v1:' + storefrontOperator;

export const storefrontDailyLimit = 10;
const expansionDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function storefrontSlotLimit(slot, expansion = null) {
  if (!/^\d{4}-\d{2}-\d{2}T(?:02|08|14|20):53:00\.000Z$/.test(slot ?? '')) return 0;
  const hour = slot.slice(11,13);
  // Only these two slots currently receive a verified storefront checkout.
  // The serializable reservation enforces the same ten-per-UTC-day ceiling.
  if (expansionDigest(expansion)) return hour === '08' || hour === '20' ? storefrontDailyLimit / 2 : 0;
  return ({'02':3,'08':2,'14':3,'20':2})[hour];
}

export function storefrontAdmissionConfig(value) {
  if (value === legacy) return { expansion: null };
  if (typeof value !== 'string' || !value.startsWith(legacy + ':expansion:')) return null;
  const expansion = value.slice((legacy + ':expansion:').length);
  return expansionDigest(expansion) ? { expansion } : null;
}
