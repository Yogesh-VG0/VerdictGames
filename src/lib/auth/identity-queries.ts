import type { QueryClient } from '@tanstack/react-query';

const privateScopes = new Set([
  'settings', 'library', 'libraryStats', 'gameReviews', 'globalReviews', 'userReviews', 'personalized', 'privateLists',
]);

export function clearIdentityQueries(client: QueryClient) {
  const filters = {
    predicate: ({ queryKey: [scope] }: { queryKey: readonly unknown[] }) =>
      typeof scope === 'string' && (privateScopes.has(scope) || scope.startsWith('admin-')),
  };
  void client.cancelQueries(filters);
  client.removeQueries(filters);
}
