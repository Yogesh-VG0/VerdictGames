'use client';

import { useSyncExternalStore } from 'react';

function currentYear() {
  return new Date().getUTCFullYear();
}

function subscribe(refresh: () => void) {
  let timer: number;
  function schedule() {
    window.clearTimeout(timer);
    refresh();
    // Timers above 2^31 ms wrap. Recheck infrequently until the UTC boundary.
    const remaining = Date.UTC(currentYear() + 1, 0, 1) - Date.now();
    timer = window.setTimeout(schedule, Math.max(1, Math.min(remaining, 2_000_000_000)));
  }
  schedule();
  window.addEventListener('pageshow', schedule);
  document.addEventListener('visibilitychange', schedule);
  return () => {
    window.clearTimeout(timer);
    window.removeEventListener('pageshow', schedule);
    document.removeEventListener('visibilitychange', schedule);
  };
}

export default function FooterYear({ initial }: { initial: number }) {
  return useSyncExternalStore(subscribe, currentYear, () => initial);
}
