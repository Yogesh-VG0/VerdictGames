// The Worker only needs this decoder. It never scans other routes on a request.
export function decodeCatalogueRoute(row, parts) {
  const [sha, type, ...sizes] = JSON.parse(row);
  const lengths = sizes.slice(8);
  const offsets = [0];
  for (let i = 0; i < 8; i++) offsets.push(offsets[i] + sizes[i]);
  return { encoding: 'gzip', lengths, sha, length: offsets[8], parts: parts[type], offsets };
}
