import { expect, it } from "vitest";
import { chartCredits } from "./StudioPicker";
import { buildSearchPagePath, parseSearchPageState } from "@/lib/search";
import { calendarDestination } from "@/lib/utils/calendar-filters";

const rows = [
  { title: "First", developer: "Studio & Partners", publisher: "Example" },
  { title: "Second", developer: "studio & Partners ", publisher: "Example Two" },
  { title: "Third", developer: "Unknown", publisher: "" },
  { title: "Fourth", developer: "a".repeat(121), publisher: "TBA" },
];

it("keeps whole company credits, their first sample, and distinct roles", () => {
  expect(chartCredits(rows, "developer")).toEqual([{ name: "Studio & Partners", sample: "First" }]);
  expect(chartCredits(rows, "publisher").map(item => item.name)).toEqual(["Example", "Example Two"]);
});

it("supports sharing a filtered chart without confusing ampersands with query parameters", () => {
  const state = parseSearchPageState({ sort: "most-reviewed", platform: "PC", developer: rows[0].developer });
  const href = new URL(buildSearchPagePath(state), "https://www.verdict.games");
  const next = parseSearchPageState(Object.fromEntries(href.searchParams));
  expect(next.games.developer).toBe(rows[0].developer);
  expect(next.games.discoveryError).toBeUndefined();
  expect(next.games.platform).toBe("PC");
});

it("sends visitors to the correct bounded calendar rather than pinning a month", () => {
  expect(calendarDestination("", "PC", false, "week")).toBe("/calendar?range=week&platform=pc");
  expect(calendarDestination("", "All", false, "last30")).toBe("/calendar?range=last30");
});
