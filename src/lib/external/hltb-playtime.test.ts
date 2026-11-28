import { describe, expect, it } from "vitest";
import { hltbPlaytimeFields, selectHltbPlaytime } from "./hltb-playtime.mjs";

describe("playtime enrichment evidence", () => {
  it("accepts only a unique exact title and converts provider seconds to hours", () => {
    const exact = { game_name: "  Example  Quest ", comp_main: 36000, comp_plus: "54000" };
    const other = { game_name: "Example Quest II", comp_main: 120 };
    expect(selectHltbPlaytime("Example Quest", [other, exact])).toEqual({
      main: 10, extras: 15, completionist: null,
    });
    expect(selectHltbPlaytime("Example Quest", [other])).toBeNull();
    expect(selectHltbPlaytime("Example Quest", [exact, exact])).toBeNull();
  });

  it("retains previously stored values on failure and missing fields on a partial refresh", () => {
    const stored = { hltb_main: 12, hltb_last_fetched: "2026-11-20T00:00:00Z" };
    const now = "2026-11-29T00:00:00Z";
    const failure = selectHltbPlaytime("Example Quest", [
      { game_name: "Example Quest", comp_main: "NaN", comp_100: -1, comp_plus: 0 },
    ]);
    expect({ ...stored, ...hltbPlaytimeFields(failure, now) }).toEqual(stored);
    const partial = selectHltbPlaytime("Example Quest", [
      { game_name: "Example Quest", comp_100: 72000 },
    ]);
    expect({ ...stored, ...hltbPlaytimeFields(partial, now) }).toEqual({
      hltb_main: 12, hltb_completionist: 20, hltb_last_fetched: now,
    });
  });
});
