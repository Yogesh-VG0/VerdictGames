import { describe, expect, it } from "vitest";
import type { Game, GXCalendarGame } from "@/lib/types";
import { dedupeGXCalendarGames, gxCalendarToGame, mergeCalendarGames, shouldHideGXCalendarEntry } from "../gx-calendar";

it('keeps exact console generations on provider calendar entries', () => {
  const preview = gxCalendarToGame(createGXCalendarGame({ platforms: ['PlayStation 4', 'Xbox One', 'Nintendo Switch 2'] }));
  expect(preview.calendarEntryPlatforms).toEqual(['PlayStation 4', 'Xbox One', 'Nintendo Switch 2']);
  expect(gxCalendarToGame(createGXCalendarGame({ platforms: ['PlayStation', 'Xbox'] })).platforms).toEqual([]);
});

describe('non-game advertising', () => {
  it.each(['ROG: Black Friday ASUS OLED campaign', 'ROG: ProArt Masters Talks', 'World of Tanks – Holiday Ops 2027'])('hides the observed campaign %s', title => {
    expect(shouldHideGXCalendarEntry(createGXCalendarGame({ title }))).toBe(true);
  });
  it('recognizes vendor event destinations and explicit advertising tags', () => {
    expect(shouldHideGXCalendarEntry(createGXCalendarGame({ url: 'https://rog.asus.com/event/offer' }))).toBe(true);
    expect(shouldHideGXCalendarEntry(createGXCalendarGame({ tagLabel: 'Sponsored' }))).toBe(true);
  });
  it.each(['Rogue Legacy 2', 'ProArt Adventures', 'Black Friday: The Game'])('preserves genuine-looking GX-only games %s', title => {
    expect(shouldHideGXCalendarEntry(createGXCalendarGame({ title, slug: null, url: null }))).toBe(false);
  });
});

function createGame(overrides: Partial<Game> = {}): Game {
  return {
    id: overrides.id ?? "game-1",
    slug: overrides.slug ?? "game-1",
    title: overrides.title ?? "Game 1",
    coverImage: overrides.coverImage ?? "https://example.com/cover.jpg",
    headerImage: overrides.headerImage ?? "https://example.com/header.jpg",
    screenshots: overrides.screenshots ?? [],
    platforms: overrides.platforms ?? ["PC"],
    genres: overrides.genres ?? ["Action"],
    tags: overrides.tags ?? [],
    developer: overrides.developer ?? "",
    publisher: overrides.publisher ?? "",
    releaseDate: overrides.releaseDate ?? "2026-04-16",
    description: overrides.description ?? "A detailed game description that is long enough to be considered usable.",
    score: overrides.score ?? 0,
    verdictLabel: overrides.verdictLabel ?? "COMING SOON",
    verdictSummary: overrides.verdictSummary ?? "",
    pros: overrides.pros ?? [],
    cons: overrides.cons ?? [],
    monetization: overrides.monetization ?? "Paid",
    performanceNotes: overrides.performanceNotes ?? "",
    monetizationNotes: overrides.monetizationNotes ?? "",
    reviewCount: overrides.reviewCount ?? 0,
    ...overrides,
  };
}

function createGXCalendarGame(overrides: Partial<GXCalendarGame> = {}): GXCalendarGame {
  return {
    title: overrides.title ?? "Game 1",
    slug: overrides.slug ?? "game-1",
    cover: overrides.cover ?? "https://example.com/gx-cover.jpg",
    releaseDate: overrides.releaseDate ?? "2026-04-16",
    originalReleaseDate: overrides.originalReleaseDate ?? "2026-04-16",
    hotGame: overrides.hotGame ?? false,
    url: overrides.url ?? null,
    ctaLabel: overrides.ctaLabel ?? null,
    tagLabel: overrides.tagLabel ?? null,
    tagColor: overrides.tagColor ?? null,
    genres: overrides.genres ?? ["Action"],
    platforms: overrides.platforms ?? ["PC"],
    ...overrides,
  };
}

it('groups a later platform launch on its event date instead of the original release day', () => {
  const source = createGame({ releaseTiming: { precision: 'day', value: '2026-04-16' }, releaseStatus: 'released' });
  const [original, launch] = mergeCalendarGames([source], [createGXCalendarGame({
    releaseDate: '2026-04-29', originalReleaseDate: '2026-04-16', platforms: ['Nintendo Switch'],
  })]);
  expect(original.releaseDate).toBe('2026-04-16');
  expect(original.releaseStatus).toBe('released');
  expect(launch.calendarOriginalReleaseDate).toBe('2026-04-16');
  expect(launch.releaseStatus).toBeUndefined();
  expect(launch.score).toBe(0);
  expect(launch.releaseTiming).toEqual({ precision: 'day', value: '2026-04-29' });
});

describe("dedupeGXCalendarGames", () => {
  it("merges confusable short-title and subtitle variants into a single fuller entry", () => {
    const items = dedupeGXCalendarGames([
      createGXCalendarGame({
        title: "MОUSE",
        slug: "muse",
        releaseDate: "2026-04-16",
        platforms: ["PC"],
      }),
      createGXCalendarGame({
        title: "Mouse: P.I. For Hire",
        slug: "mouse-pi-for-hire",
        releaseDate: "2026-04-16",
        platforms: ["PC", "PlayStation 5", "Xbox Series X|S"],
        genres: ["Action", "Shooter"],
      }),
    ]);

    expect(items).toHaveLength(1);
    expect(items[0]?.title).toBe("Mouse: P.I. For Hire");
    expect(items[0]?.slug).toBe("mouse-pi-for-hire");
    expect(items[0]?.platforms).toEqual(["PC", "PlayStation 5", "Xbox Series X|S"]);
  });
});

describe("mergeCalendarGames", () => {
  it("filters promo demo rows from the final merged calendar output", () => {
    const merged = mergeCalendarGames([
      createGame({
        id: "promo-1",
        slug: "gta-6-demo",
        title: "GTA 6 Demo",
        releaseDate: "2026-04-01",
      }),
      createGame({
        id: "real-1",
        slug: "grime-ii",
        title: "Grime II",
        releaseDate: "2026-04-01",
        verdictLabel: "WORTH IT",
        reviewCount: 100,
      }),
    ], []);

    expect(merged.map((game) => game.slug)).toEqual(["grime-ii"]);
  });

  it("prefers the stronger canonical db representative when matching gx context", () => {
    const merged = mergeCalendarGames(
      [
        createGame({
          id: "short-1",
          slug: "muse",
          title: "MОUSE",
          releaseDate: "2026-04-16",
          description: "",
          coverImage: "https://example.com/short-cover.jpg",
          headerImage: "https://example.com/short-header.jpg",
          platforms: ["PC"],
          genres: ["Action"],
          reviewCount: 6,
          confidence: 0.2,
        }),
        createGame({
          id: "full-1",
          slug: "mouse-pi-for-hire",
          title: "MOUSE: P.I. For Hire",
          releaseDate: "2026-04-16",
          description: "Join private investigator Jack Pepper on a guns blazing adventure through a noir city.",
          coverImage: "https://example.com/full-cover.jpg",
          headerImage: "https://example.com/full-header.jpg",
          platforms: ["PC", "PlayStation 5", "Xbox Series X|S", "Nintendo Switch"],
          genres: ["Action", "Indie"],
          publisher: "PlaySide",
          reviewCount: 50,
          confidence: 0.5,
        }),
      ],
      [
        createGXCalendarGame({
          title: "MОUSE",
          slug: "muse",
          releaseDate: "2026-04-16",
          platforms: ["PC"],
        }),
      ],
    );

    expect(merged).toHaveLength(1);
    expect(merged[0]?.slug).toBe("mouse-pi-for-hire");
    expect(merged[0]?.title).toBe("MOUSE: P.I. For Hire");
    expect(merged[0]?.calendarHasDetailPage).toBe(true);
  });
});

it('does not invent a signed game URL for a provider-only slug', () => {
  const entry = createGXCalendarGame({ slug: 'new-unmatched-entry', url: 'https://example.com/game' });
  for (const game of [gxCalendarToGame(entry), ...mergeCalendarGames([], [entry])]) {
    expect(game.calendarHasDetailPage).toBe(false);
    expect(game.calendarUrl).toBe(entry.url);
  }
});

it('keeps UTC days, selected months and navigation aligned across the year boundary', async () => {
  const {getCalendarDay, getCalendarMonthKey, buildCalendarMonthOptions, buildCalendarApiPath} = await import('../gx-calendar');
  const evening = new Date('2027-01-01T01:00:00+05:30');
  const explicitMonth = getCalendarMonthKey();
  expect(buildCalendarApiPath(explicitMonth)).toBe('/api/calendar?month=' + explicitMonth);
  expect(getCalendarDay(evening)).toBe('2026-12-31');
  expect(getCalendarMonthKey(evening)).toBe('2026-12');
  const midnight = new Date('2026-12-31T16:00:00-08:00');
  expect(getCalendarDay(midnight)).toBe('2027-01-01');
  expect(buildCalendarMonthOptions('2027-01', midnight)[3]).toMatchObject({key:'2027-01', label:'January 2027'});
});

it('does not infer a new platform from a later feed day alone', () => {
  const entry = createGXCalendarGame({releaseDate:'2026-05-20',platforms:['PC','iOS']});
  expect(gxCalendarToGame(entry).calendarEntryTag).toBeNull();
  expect(gxCalendarToGame({...entry,tagLabel:'Platform launch'}).calendarEntryTag).toBe('Platform launch');
});
