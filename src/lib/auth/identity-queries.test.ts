import { QueryClient } from '@tanstack/react-query';
import { expect, it } from 'vitest';
import { clearIdentityQueries } from './identity-queries';

it('evicts private and administrator query data on an identity change', async () => {
  const client = new QueryClient();
  const adminUsers = ['admin-users', 1, 'fixture'];
  const settings = ['settings', 'fixture'];
  const library = ['library', 'playing', 'fixture'];
  const publicGame = ['game', 'fixture'];
  for (const queryKey of [adminUsers, library, settings, publicGame]) client.setQueryData(queryKey, {});

  let aborted = false;
  const pending = client.fetchQuery({
    queryKey: ['admin-audit'],
    queryFn: ({ signal }) => new Promise((resolve) => {
      signal.addEventListener('abort', () => { aborted = true; resolve(null); });
    }),
  });
  const settled = pending.catch(() => null);
  clearIdentityQueries(client);
  await settled;

  expect(aborted).toBe(true);
  expect(client.getQueryData(adminUsers)).toBeUndefined();
  expect(client.getQueryData(settings)).toBeUndefined();
  expect(client.getQueryData(library)).toBeUndefined();
  expect(client.getQueryState(['admin-audit'])).toBeUndefined();
  expect(client.getQueryData(publicGame)).toEqual({});
});
