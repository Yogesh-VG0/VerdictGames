// Input is the validated ID-ordered public projection. A fresh result array
// lets the hub append reviewed credits without mutating another studio's rows.
export function studioBuildIndex<T extends { id: string; developer: string | null }>(rows: T[]) {
  const byName = new Map<string, T[]>();
  const byId = new Map<string, T>();
  for (const row of rows) {
    byId.set(row.id, row);
    if (!row.developer) continue;
    const group = byName.get(row.developer);
    if (group) group.push(row);
    else byName.set(row.developer, [row]);
  }
  const ordered = (items: T[]) => items.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return {
    names: [...byName.keys()],
    members(names: string[]) {
      if (names.length === 1) return byName.get(names[0])?.slice() ?? [];
      return ordered([...new Set(names)].flatMap(name => byName.get(name) ?? []));
    },
    credits(ids: string[]) {
      return ordered([...new Set(ids)].flatMap(id => byId.get(id) ?? []));
    },
  };
}
