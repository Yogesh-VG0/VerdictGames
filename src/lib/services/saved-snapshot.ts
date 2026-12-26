import { AsyncLocalStorage } from 'node:async_hooks';
import { after } from 'next/server';

const savedOnly = new AsyncLocalStorage<true>();

/** Call first inside a cached builder. A saved read must never start a build. */
export function requireSavedSnapshot() {
  if (savedOnly.getStore()) throw new Error('No saved snapshot');
}

export function readSavedOnly<T>(read:()=>Promise<T>):Promise<T> {
  return savedOnly.run(true,read);
}

/** Prefer the current snapshot. When it is still being built or its refresh
 * failed, use the previous complete one and finish the build afterwards. */
export async function readCurrentOrSaved<T>(current:Promise<T>, saved:()=>Promise<T>, keepAlive:(work:Promise<unknown>)=>void, wait = 1200):Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settled = await Promise.race([
    current.then(value => ({value}), () => 'failed' as const),
    new Promise<'pending'>(resolve => { timer = setTimeout(resolve,wait,'pending'); }),
  ]).finally(() => clearTimeout(timer));
  if (typeof settled === 'object') return settled.value;
  const previous = await saved().then(value => ({value}), () => undefined);
  if (!previous) return current;
  keepAlive(current.catch(() => undefined));
  return previous.value;
}

export function finishAfterResponse(work:Promise<unknown>) {
  // Static generation and tests have no response to extend.
  try { after(() => work); } catch { void work; }
}

/** Share pending work only between callers with identical inputs. Settled
 * entries are removed, so this never becomes a second cache. */
export function sharePending<T>(capacity = Infinity) {
  const pending = new Map<string,Promise<T>>();
  return (key:string, start:()=>Promise<T>) => {
    const existing = pending.get(key);
    if (existing) return existing;
    if (pending.size >= capacity) return start();
    const work = start().finally(() => { if (pending.get(key) === work) pending.delete(key); });
    pending.set(key,work);
    return work;
  };
}
