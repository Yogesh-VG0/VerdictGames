// Match the raw search string so duplicates and encoded aliases stay dynamic.
export function cataloguePickerSlug(pathname, search) {
  return pathname === '/compare' ? /^[?]g1=([a-z0-9-]{1,100})$/.exec(search)?.[1] : undefined;
}
