// The Worker only needs this decoder. It never scans other routes on a request.
export function decodeCatalogueRoute(row, parts) {
  const [sha, type, ...sizes] = JSON.parse(row);
  const count = parts[type].length;
  const lengths = sizes.slice(count);
  const offsets = [0];
  for (let i = 0; i < count; i++) offsets.push(offsets[i] + sizes[i]);
  return { encoding: 'gzip', lengths, sha, length: offsets[count], parts: parts[type], offsets };
}
