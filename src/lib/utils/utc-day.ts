const DAY_MS = 86_400_000;

export function utcDay(instant = Date.now()) {
  return new Date(instant).toISOString().slice(0, 10);
}

// A result can depend on the civil day even if the URL has no date. Bound
// both CDN freshness and stale serving, including a request spanning midnight.
export function dailyCacheControl(start: number, fresh: number, stale: number, now = Date.now()) {
  const midnight = start - start % DAY_MS + DAY_MS;
  const remaining = Math.floor((midnight - now) / 1000);
  if (remaining < 1) return 'no-store';
  const age = Math.min(fresh, remaining);
  return `s-maxage=${age}, stale-while-revalidate=${Math.min(stale, remaining - age)}`;
}

// Run once per visible UTC day. Sleeping tabs, including pages restored
// from back-forward cache, catch up once instead of replaying missed days.
export function observeUtcDay(initial: string, onChange: (day: string) => void) {
  let previous = initial;
  let timer: number;
  function check() {
    window.clearTimeout(timer);
    if (document.visibilityState === 'hidden') return;
    const now = Date.now();
    const day = utcDay(now);
    timer = window.setTimeout(check, DAY_MS - now % DAY_MS);
    if (day !== previous) {
      previous = day;
      onChange(day);
    }
  }
  timer = window.setTimeout(check, 0);
  window.addEventListener('pageshow', check);
  document.addEventListener('visibilitychange', check);
  return () => {
    window.clearTimeout(timer);
    window.removeEventListener('pageshow', check);
    document.removeEventListener('visibilitychange', check);
  };
}
