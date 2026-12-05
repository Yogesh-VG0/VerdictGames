import { describe, expect, it } from 'vitest';
import { collapsePlatforms } from './platform';

describe('compact platform labels', () => {
  it('keeps the supported desktop and mobile operating systems', () => {
    expect(collapsePlatforms(['Linux', 'PC', 'iOS'])).toEqual({ visible: ['Linux', 'PC', 'iOS'], overflow: 0 });
    expect(collapsePlatforms(['macOS', 'Linux', 'iOS', 'Android'], 2)).toEqual({ visible: ['macOS', 'Linux'], overflow: 2 });
  });

  it('collapses console generations without inventing a supported platform', () => {
    expect(collapsePlatforms(['PlayStation 4', 'Xbox One', 'Nintendo Switch 2'])).toEqual({
      visible: ['PlayStation 4', 'Xbox One', 'Nintendo Switch 2'], overflow: 0,
    });
    expect(collapsePlatforms(['PlayStation 4', 'PlayStation 5', 'Xbox Series X|S', 'Xbox One'], 1)).toEqual({
      visible: ['PlayStation 4'], overflow: 1,
    });
  });
});
