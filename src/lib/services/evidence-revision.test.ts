import { expect, it } from 'vitest';
import { evidenceRevision } from './evidence-revision';
import { findStudioNames } from './developers';

it('identifies the reviewed evidence with a short stable key', () => {
  expect(evidenceRevision).toMatch(/^[a-f0-9]{12}$/);
});

it('resolves one plain studio slug without accepting similar names', async () => {
  const patterns: string[] = [];
  const read = async (pattern: string) => {
    patterns.push(pattern);
    return ['LUDO Thinking', 'Ludo-Thinking', 'Ludo Thinking Games', 'LUDO Thinking', 'Ludo Rethinking'];
  };
  expect(await findStudioNames('ludo-thinking', read)).toEqual(['LUDO Thinking', 'Ludo-Thinking']);
  expect(patterns).toEqual(['%ludo%thinking%']);
  expect(await findStudioNames('missing-studio', read)).toBeUndefined();
  for (const slug of ['', '%', 'a_b', '-a', 'a--b']) expect(await findStudioNames(slug, read)).toBeUndefined();
  expect(patterns).toHaveLength(2);
});
