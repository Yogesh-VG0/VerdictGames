// Exact membership only. These patterns select candidate paths, never identity
// or visibility. Keep the outer capture for the external origin's /$1 rewrite.
export function cataloguePathPatterns(paths) {
  if (!Array.isArray(paths) || !paths.length || paths.length > 20_000 ||
      new Set(paths).size !== paths.length) throw Error('Invalid route inventory');
  const patterns = [];
  const ordered = [...paths].sort();
  let start = '', entries = '';
  for (const path of ordered) {
    const match = typeof path === 'string' && /^\/(game|developers)\/([a-z0-9_-]{1,150})$/.exec(path);
    if (!match || (match[1] === 'game' && match[2].length > 100)) throw Error('Invalid catalogue path');
    const prefix = '^/(' + match[1] + '/(?:';
    // Keep expressions small enough to compile and review independently.
    if (prefix !== start || start.length + entries.length + match[2].length + 4 > 3800) {
      if (entries) patterns.push(start + entries + '))$');
      start = prefix;
      entries = '';
    }
    entries += (entries ? '|' : '') + match[2];
  }
  patterns.push(start + entries + '))$');
  return patterns;
}
