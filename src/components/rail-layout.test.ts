import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');

// The scrolling track grows to fit its cards. A card sized as a percentage of
// that track becomes a 900px poster, which no overflow check can notice.
it('sizes Home cards from the visible row, never from the scrolling track', () => {
  for (const file of ['./HomeCardRail.tsx', './HomepageClientSections.tsx', './HomepageMostAnticipatedSection.tsx', './ui/Skeleton.tsx']) {
    expect(read(file)).toContain('vg-rail-card');
    expect(read(file)).not.toMatch(/w-\[calc\([^\]]*100%/);
  }
  const css = read('../app/globals.css');
  expect(css).toMatch(/\.vg-rail \{container-type:inline-size\}/);
  expect(css).toMatch(/min-width:1440px\) \{\.vg-rail-card \{width:calc\(\(100cqi - 5rem\) \/ 6\)/);
});

it('delivers Deals, Free and Subscriptions with their page', () => {
  const source = read('./CatalogueResults.tsx');
  for (const prop of ['initialDealsData', 'initialFreeData', 'initialTopGamesData']) expect(source).toContain(prop + '={');
});
