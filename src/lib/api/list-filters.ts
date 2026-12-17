export function listFilters(params: URLSearchParams) {
  const page = Number(params.get('page') || 1);
  const scope = params.get('scope') || 'public';
  const owner = params.get('owner') || undefined;
  const kind = params.get('kind') || 'all';
  const summaryView = params.get('view') === 'summary';
  if (!['all', 'editorial', 'community'].includes(kind)) return { error: 'Invalid collection type.' } as const;
  if (!Number.isInteger(page) || page < 1 || page > 1000 || !['public', 'mine'].includes(scope) || owner && !/^[a-f0-9-]{36}$/i.test(owner)) return { error: 'Invalid list filters.' } as const;
  return { page, scope, owner, kind, summaryView };
}
