import { AsyncLocalStorage } from 'node:async_hooks';

type Rail = 'hero' | 'trending' | 'new_releases' | 'top_rated' | 'recommendations' | 'deals';
type BrowsePhase = 'browse_total' | 'browse_edge' | 'browse_cards' | 'browse_source' | 'browse_database'
  | 'browse_provider' | 'browse_upcoming' | 'browse_activity' | 'browse_serialization';
type Phase = `rail_${Rail}` | `refresh_${Rail}` | BrowsePhase
  | 'homepage_total' | 'rail_queue' | 'database' | 'candidate_selection' | 'candidate_hydration'
  | 'provider_snapshot' | 'provider_fetch' | 'provider_fallback' | 'serialization';

type Sample = { elapsed: number; active: number };
const timings = new AsyncLocalStorage<Map<Phase, Sample>>();

export function withHomepageTimings<T>(read: (header: () => string) => Promise<T>): Promise<T> {
  const phases = new Map<Phase, Sample>();
  return timings.run(phases, () => read(() => Array.from(phases, ([phase, sample]) =>
    `${phase};dur=${sample.elapsed.toFixed(1)}${sample.active ? ';desc="in-flight"' : ''}`).join(', ')));
}

export function startHomepagePhase(phase: Phase): () => void {
  const phases = timings.getStore();
  if (!phases) return () => {};
  const sample = phases.get(phase) ?? { elapsed: 0, active: 0 };
  phases.set(phase, sample);
  sample.active++;
  const start = performance.now();
  // Repeated or overlapping operations contribute cumulative time.
  return () => {
    sample.elapsed += performance.now() - start;
    sample.active--;
  };
}

export async function measureHomepagePhase<T>(phase: Phase, read: () => T | PromiseLike<T>): Promise<T> {
  const end = startHomepagePhase(phase);
  try {
    return await read();
  } finally {
    end();
  }
}

export const measureBrowsePhase: <T>(phase: BrowsePhase, read: () => T | PromiseLike<T>) => Promise<T> =
  measureHomepagePhase;

export function withBrowseTimings<T>(scope: 'api' | 'page', read: () => Promise<T>, attach?: (result: T, header: string) => void): Promise<T> {
  return withHomepageTimings(async header => {
    const start = performance.now();
    try {
      const result = await measureBrowsePhase('browse_total', read);
      attach?.(result, header());
      return result;
    } finally {
      if (performance.now() - start >= 1500) {
        console.info(JSON.stringify({ event: 'slow_browse_read', scope, timing: header() }));
      }
    }
  });
}
