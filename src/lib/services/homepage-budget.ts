import { AsyncLocalStorage } from 'node:async_hooks';
import { verifiedVercelHome } from './homepage-isr';

const budget = new AsyncLocalStorage<AbortSignal>();

/** Combine the section budget with a transport's narrower timeout. */
export function homepageSignal(signal: AbortSignal): AbortSignal {
  const section = budget.getStore();
  return section ? AbortSignal.any([signal, section]) : signal;
}

export function currentHomepageSignal(): AbortSignal | undefined {
  return budget.getStore();
}

export async function boundedHomepageRead<T>(ms: number, read: () => Promise<T>): Promise<T> {
  const signal = homepageSignal(AbortSignal.timeout(ms));
  signal.throwIfAborted();
  let rejectOnAbort: () => void = () => {};
  const deadline = new Promise<never>((_, reject) => {
    rejectOnAbort = () => reject(signal.reason);
    signal.addEventListener('abort', rejectOnAbort, { once: true });
  });
  try {
    // This also bounds framework cache lookups. Network calls inside the work
    // receive the same signal and queued refreshes remove themselves on abort.
    return await Promise.race([deadline, budget.run(signal, read)]);
  } finally {
    signal.removeEventListener('abort', rejectOnAbort);
  }
}

// Only the guarded page render may use background regeneration deadlines.
// API requests running concurrently retain their interactive limits.
const cacheRender = new AsyncLocalStorage<boolean>();

export function withCachedHomeRender<T>(read: () => Promise<T>): Promise<T> {
  return verifiedVercelHome() ? cacheRender.run(true, read) : read();
}

export function renderingCachedHome() {
  return cacheRender.getStore() === true;
}

/**
 * Share a pending public read without letting its first caller own the
 * transport. Each caller retains its outer boundedHomepageRead deadline.
 * The source keeps its transport timeout and is cancelled when no caller
 * still needs it. Never let an aborted entry capture a new caller.
 */
export function createBudgetedPublicRead<T>(capacity = 128) {
  type Entry = { controller: AbortController; work: Promise<T>; listeners: Set<() => void> };
  const active = new Map<string, Entry>();
  return (key: string, read: () => Promise<T>): Promise<T> => {
    const caller = currentHomepageSignal();
    if (caller?.aborted) return Promise.reject(caller.reason);
    let entry = active.get(key);
    if (!entry) {
      if (active.size >= capacity) return Promise.resolve().then(read);
      const controller = new AbortController();
      const listeners = new Set<() => void>();
      const work = Promise.resolve().then(() => {
        controller.signal.throwIfAborted();
        return budget.run(controller.signal, read);
      }).then(value => {
        // A transport may finish despite cancellation. Never publish that
        // value into a cache after the last interested caller has gone.
        controller.signal.throwIfAborted();
        return value;
      }).finally(() => {
        if (active.get(key)?.controller === controller) active.delete(key);
        for (const detach of listeners) detach();
        listeners.clear();
      });
      entry = { controller, work, listeners };
      active.set(key, entry);
    }

    const { controller, work, listeners } = entry;
    const detach = () => caller?.removeEventListener('abort', leave);
    const leave = () => {
      listeners.delete(detach);
      if (listeners.size === 0) {
        if (active.get(key)?.controller === controller) active.delete(key);
        controller.abort(caller?.reason);
      }
    };
    listeners.add(detach);
    caller?.addEventListener('abort', leave, { once: true });
    return work;
  };
}
