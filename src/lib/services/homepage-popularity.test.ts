import { describe, expect, it } from "vitest";
import type { GameRow } from "@/lib/supabase/types";
import { homeActivityPreview, selectPublicPopularity } from "./homepage-popularity";

const now = Date.parse("2026-11-26T12:00:00Z");
const observed = (hoursAgo: number) => new Date(now - hoursAgo * 3_600_000).toISOString();
function row(id: number, values: Partial<GameRow> = {}): GameRow {
  return {
    id: String(id), slug: `game-${id}`, title: `Game ${id}`,
    steam_app_id: id, release_date: "2024-05-15", release_status: "released",
    cover_image: "https://images.igdb.com/igdb/image/upload/t_cover_big/co123.jpg",
    description: "A standalone game with an extended single-player adventure.",
    platforms: ["PC"], genres: ["Adventure"], tags: [], score: 88, verdict_score: 88, confidence: 0.9,
    ...values,
  } as GameRow;
}

describe("homepage popularity evidence", () => {
  it("preserves both chart leaders without double-counting games or treating old observations as live", () => {
    const candidates = [
      row(1, { current_players: 5000, players_updated_at: observed(3), momentum: Math.log(1.2) }),
      row(2, { current_players: 1000, players_updated_at: observed(3), momentum: Math.log(1.6) }),
      row(3, { current_players: 8000, players_updated_at: observed(169), momentum: Math.log(1.8) }),
      row(4, { current_players: 2000, players_updated_at: observed(3) }),
    ];
    expect(homeActivityPreview(candidates, 5, now).map(item => [item.row.id, item.reason])).toEqual([
      ["1", "Popular Now"], ["2", "Trending Up"], ["4", "Popular Now"],
    ]);
    expect(homeActivityPreview(candidates, 1, now)).toHaveLength(1);
  });

  it("distinguishes growth, activity, dated momentum, long-term evidence and editorial picks", () => {
    const rows = [
      row(4, { steam_total_count: 100_000, players_updated_at: observed(169), current_players: 5000, momentum: 0.2 }),
      row(2, { players_updated_at: observed(3), current_players: 5000, momentum: -0.2 }),
      row(1, { players_updated_at: observed(24), current_players: 1000, momentum: Math.log(1.2) }),
      row(3, { players_updated_at: observed(168), current_players: 1000, momentum: Math.log(1.2) }),
      row(5, { is_trending_manual: true }),
      row(6, { review_count: 500_000 }),
      row(7, { players_updated_at: observed(-1), current_players: 5000, momentum: 0.2 }),
      row(8, { release_status: "withdrawn", is_trending_manual: true }),
      row(9, { is_provisional: true, is_trending_manual: true }),
      row(10, { players_updated_at: observed(3), current_players: 5000, momentum: 0.2, steam_app_id: null }),
      row(11, { release_date: "2025-12-31", release_status: null, is_trending_manual: true }),
    ];
    const result = selectPublicPopularity(rows, 20, now);
    expect(result.picks.map(({ reason }) => reason)).toEqual([
      "Trending Up", "Popular Now", "Past Momentum", "Established Popularity", "Editor's Pick",
    ]);
    expect(result.exclusions).toMatchObject({ release: 3, evidence: 3 });
    expect(selectPublicPopularity(rows, 20, now, { stableOnly: true }).picks.map(({ reason }) => reason))
      .toEqual(["Established Popularity", "Editor's Pick"]);
  });

  it("keeps the verified current Steam identity across overlapping evidence pools", () => {
    const current = row(1, { title: "Counter-Strike 2", steam_app_id: 730, players_updated_at: observed(3), current_players: 3500, momentum: 0.15 });
    const old = row(2, { title: "Counter-Strike: Global Offensive", steam_app_id: 730, steam_total_count: 5_000_000 });
    const result = selectPublicPopularity([old, current, current], 20, now);
    expect(result.picks.map(({row, reason}) => [row.title, reason])).toEqual([["Counter-Strike 2", "Trending Up"]]);
    expect(result.exclusions.duplicate).toBe(2);
  });

  it("includes growing games in the separate active player ranking without changing homepage placement", () => {
    const rising = row(1, { current_players: 50_000, players_updated_at: observed(4), momentum: 0.2, steam_total_count: 80_000 });
    const popular = row(2, { current_players: 10_000, players_updated_at: observed(8) });
    const stale = row(3, { current_players: 900_000, players_updated_at: observed(25), momentum: 0.2 });
    const hidden = row(4, { is_adult: true, current_players: 1_000_000, players_updated_at: observed(1) });
    const rows = [popular, stale, hidden, rising];

    expect(selectPublicPopularity(rows, 20, now).picks[0].reason).toBe("Trending Up");
    expect(selectPublicPopularity(rows, 20, now, { activity: "Popular Now" }).picks.map(({ row }) => row.id))
      .toEqual(["1", "2"]);
    expect(selectPublicPopularity(rows, 20, now, { activity: "Established Popularity" }).picks.map(({ row }) => row.id))
      .toEqual(["1"]);
  });
});
