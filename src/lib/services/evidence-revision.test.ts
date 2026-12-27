import { expect, it, vi } from 'vitest';
import { evidenceRevision } from './evidence-revision';
import { findStudioNames, resolveStudioNames } from './developers';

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
  expect(patterns).toEqual(['%l%u%d%o%t%h%n%n%g%']);
  expect(await findStudioNames('missing-studio', read)).toBeUndefined();
  for (const slug of ['', '%', 'a_b', '-a', 'a--b']) expect(await findStudioNames(slug, read)).toBeUndefined();
  expect(patterns).toHaveLength(2);
});

it('retains punctuation variants and ampersand credits without guessing from similar names', async () => {
  const read = vi.fn(async () => ['No.Eye Soft', 'NoEye-Soft', 'NoEye Software', 'A & B', 'A and B']);
  expect(await findStudioNames('noeye-soft', read)).toEqual(['No.Eye Soft', 'NoEye-Soft']);
  expect(await findStudioNames('a-and-b', read)).toEqual(['A & B', 'A and B']);
  expect(read).toHaveBeenLastCalledWith('%a%b%');
  expect(await findStudioNames('a', async () => Array(401).fill('A'))).toBeUndefined();
});

it('lets the directory win even after starting the slow lookup and cancels that lookup', async () => {
  vi.useFakeTimers();
  try {
    const directory = Promise.withResolvers<Record<string, string[]>>();
    const slow = vi.fn((_pattern: string, signal: AbortSignal) => new Promise<string[]>((_, reject) =>
      signal.addEventListener('abort', () => reject(Error('cancelled')))));
    const pending = resolveStudioNames('studio', directory.promise, slow);
    await vi.advanceTimersByTimeAsync(599);
    expect(slow).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(slow).toHaveBeenCalledTimes(1);
    directory.resolve({studio:['Studio']});
    await expect(pending).resolves.toEqual(['Studio']);
    expect(slow.mock.calls[0][1].aborted).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it('distinguishes an absent studio from an unavailable directory', async () => {
  const read = vi.fn(async () => ['Studio']);
  await expect(resolveStudioNames('studio', Promise.resolve({}), read)).resolves.toBeUndefined();
  expect(read).not.toHaveBeenCalled();
  await expect(resolveStudioNames('studio', Promise.reject(Error('offline')), read)).resolves.toEqual(['Studio']);
  await expect(resolveStudioNames('absent', Promise.reject(Error('offline')), read)).rejects.toThrow('offline');
});

it('keeps short aliases complete without accepting wildcard or punctuation lookalikes', async () => {
  const source = ['K.I.D.', 'Kid', 'KİD', 'Kid Games', 'K_id', 'K-Id', 'K!i!d'];
  const read = vi.fn(async (pattern: string) => source.filter(name => new RegExp(pattern).test(name)));
  expect(await findStudioNames('kid', read)).toEqual(['K!i!d', 'K.I.D.', 'Kid', 'KİD']);
  expect(await findStudioNames('a'.repeat(151), read)).toBeUndefined();
  expect(read).toHaveBeenCalledTimes(1);
});

it('keeps waiting for the shared directory after a truncated fallback', async () => {
  vi.useFakeTimers();
  try {
    const directory = Promise.withResolvers<Record<string, string[]>>();
    const pending = resolveStudioNames('rare', directory.promise, async () => Array(401).fill('Rare'));
    await vi.advanceTimersByTimeAsync(650);
    directory.resolve({rare:['Rare', 'Rare.']});
    await expect(pending).resolves.toEqual(['Rare', 'Rare.']);
  } finally {
    vi.useRealTimers();
  }
});
