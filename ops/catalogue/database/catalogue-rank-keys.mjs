/** Preserve the maximum number of existing row keys in the exact desired order.
 * The difference between a retained key and its position is nondecreasing. */
export function catalogueRankKeys(previous, orderedIds) {
  const old = new Map(previous);
  if (old.size !== previous.length || new Set(orderedIds).size !== orderedIds.length ||
      new Set(old.values()).size !== old.size || [...old.values()].some(rank => !Number.isSafeInteger(rank) || rank <= 0)) {
    throw new Error("Duplicate or invalid catalogue rank identity");
  }
  const values = [];
  const indices = [];
  const parents = new Map();
  for (const [index, id] of orderedIds.entries()) {
    const rank = old.get(id);
    if (rank === undefined || rank < index + 1) continue;
    const gap = rank - index;
    let low = 0;
    let high = values.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (values[middle] <= gap) low = middle + 1;
      else high = middle;
    }
    parents.set(index, indices[low - 1]);
    values[low] = gap;
    indices[low] = index;
  }
  const anchors = new Set();
  for (let index = indices.at(-1); index !== undefined; index = parents.get(index)) anchors.add(index);
  let last = 0;
  return orderedIds.map((id, index) => {
    const rank = anchors.has(index) ? old.get(id) : last + 1;
    if (!Number.isSafeInteger(rank) || rank <= last) throw new Error("Invalid sparse catalogue ordering");
    last = rank;
    return rank;
  });
}
