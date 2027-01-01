import {expect, it} from 'vitest';
import {steamReviewPreview, reviewPage} from './steam-review-preview';

it('shows Steam headings and link captions as plain text without consuming ordinary brackets', () => {
  expect(steamReviewPreview('[h1]Title[/h1][b]Great[/b] [URL=example]game[/url] [PC]')).toBe('Title Great game [PC]');
});

it('keeps nested and truncated spoilers hidden', () => {
  expect(steamReviewPreview('A [spoiler]a[SPOILER]b[/spoiler]c[/spoiler] B [spoiler]d')).toBe('A [Spoiler hidden] B [Spoiler hidden]');
});

it('shows the last available page if a refresh shrinks the collection', () => {
  expect(reviewPage([1,2,3,4], 7, 3)).toEqual({current:2,totalPages:2,items:[4]});
  expect(reviewPage([1], 2, 3).items).toEqual([1]);
});
