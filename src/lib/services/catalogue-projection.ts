// Keep PostgREST aliases at the transport boundary. Callers and saved
// snapshots always use the original database names and column order.
export function catalogueProjection(columns: string) {
  const fields = columns.split(',');
  if (new Set(fields).size !== fields.length ||
      fields.some(name => !/^[a-z][a-z0-9_]*$/.test(name) || name === 'constructor'))
    throw Error('Invalid catalogue columns');
  const keys = fields.map((_, i) => i < 26 ? String.fromCharCode(97 + i) : 'c' + i);
  const select = fields.map((name, i) => keys[i] + ':' + name).join(',');
  return {
    select,
    decode<T>(rows: unknown): T[] {
      if (!Array.isArray(rows)) throw Error('Missing catalogue rows');
      return rows.map(row => {
        if (!row || typeof row !== 'object' || Array.isArray(row) ||
            Object.keys(row).length !== fields.length)
          throw Error('Incomplete catalogue projection');
        const record: Record<string, unknown> = {};
        for (let i = 0; i < fields.length; i++) {
          const key = keys[i];
          if (!Object.hasOwn(row, key) || row[key] === undefined)
            throw Error('Unknown catalogue projection');
          record[fields[i]] = row[key];
        }
        return record as T;
      });
    },
  };
}
