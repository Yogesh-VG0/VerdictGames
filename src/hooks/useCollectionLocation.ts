'use client';

import { useSyncExternalStore } from 'react';

const changed = 'verdict:collection-location';
function subscribe(notify: () => void) {
  window.addEventListener('popstate',notify);
  window.addEventListener(changed,notify);
  return () => {
    window.removeEventListener('popstate',notify);
    window.removeEventListener(changed,notify);
  };
}

export function useCollectionLocation() {
  const search = useSyncExternalStore(subscribe, () => location.search, () => '');
  const params = new URLSearchParams(search);
  const value = params.get('page') ?? '';
  const page = /^(?:[1-9]\d?|100)$/.test(value) ? Number(value) : 1;
  function navigate(changes: Record<string, string | number | null>, scroll = false) {
    const url = new URL(location.href);
    for (const [key,entry] of Object.entries(changes)) {
      if (entry == null || entry === '' || key === 'page' && entry === 1) url.searchParams.delete(key);
      else url.searchParams.set(key,String(entry));
    }
    if (url.href === location.href) return;
    window.history.pushState(null,'',url);
    window.dispatchEvent(new Event(changed));
    if (scroll) window.scrollTo({top:0,behavior:'instant'});
  }
  return { params, page, navigate };
}
