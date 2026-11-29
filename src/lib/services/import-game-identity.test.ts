import { expect, it, vi } from "vitest";
import { ingestGameDirect } from "../../../scripts/lib/ingest-pipeline.mjs";

const provider = vi.hoisted(() => ({ rawg: vi.fn() }));
vi.mock("../../../scripts/lib/rawg-client.mjs", () => ({ rawgFetchJson: provider.rawg }));

it("rejects the resolved provider title before writing the game or its mappings", async () => {
  provider.rawg.mockImplementation(async (endpoint: string) => {
    if (endpoint === "/games") return { results: [{ id: 21, name: "Saga", slug: "saga" }] };
    if (endpoint === "/games/21") return { id: 21, name: "Saga Special Edition" };
    return { results: [] };
  });
  const sql = vi.fn().mockResolvedValue([]);
  const check = vi.fn(() => "unexpected edition");
  const result = await ingestGameDirect(sql as never, "Saga", { expectedSlug: "saga", rejectResolvedTitle: check });
  expect(check).toHaveBeenCalledWith("Saga Special Edition");
  expect(result).toMatchObject({ success: false, gameId: null, message: 'Rejected matched title "Saga Special Edition" (unexpected edition)' });
  expect(sql).toHaveBeenCalledTimes(1);
  expect(sql.mock.calls[0][0].join("")).toMatch(/^SELECT/);
});
