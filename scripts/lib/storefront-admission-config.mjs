// The workflow already passes this owner-controlled variable to the pinned writer.
export const storefrontOperator = '10f15f968af22bb2131bd7d1c166a7c5a86e1e6a4e2065077c055376f1cd37fc';
const legacy = 'igdb-steam-v1:' + storefrontOperator;

export function storefrontAdmissionConfig(value) {
  if (value === legacy) return { expansion: null };
  if (typeof value !== 'string' || !value.startsWith(legacy + ':expansion:')) return null;
  const expansion = value.slice((legacy + ':expansion:').length);
  return /^[a-f0-9]{64}$/.test(expansion) ? { expansion } : null;
}
