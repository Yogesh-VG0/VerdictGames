// Plain text only. Never interpret user-supplied HTML or create external links.
export function steamReviewPreview(text: string) {
  let depth = 0;
  const output: string[] = [];
  for (const piece of text.split(/(\[\/?spoiler\])/i)) {
    if (/^\[spoiler\]$/i.test(piece)) {
      if (depth++ === 0) output.push('[Spoiler hidden]');
    } else if (/^\[\/spoiler\]$/i.test(piece)) {
      depth = Math.max(0, depth - 1);
    } else if (!depth) {
      output.push(piece);
    }
  }
  return output.join('')
    .replace(/\[\/?(?:b|i|u|s|strike|code|noparse|url|img)(?:=[^\]\r\n]*)?\]/gi, '')
    .replace(/\[\/?(?:h[1-3]|quote|list|olist|hr|\*)(?:=[^\]\r\n]*)?\]/gi, ' ')
    .replace(/\s+/g, ' ').trim();
}

export function reviewPage<T>(reviews: T[], page: number, size: number) {
  const totalPages = Math.ceil(reviews.length / size);
  const current = Math.max(1, Math.min(page, totalPages));
  return {current, totalPages, items: reviews.slice((current - 1) * size, current * size)};
}
