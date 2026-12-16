import { afterEach, expect, it, vi } from "vitest";
import { getAllEditorialReviews } from "./api";

afterEach(() => vi.unstubAllGlobals());
const empty = { page: 1, pageSize: 20, total: 0, reviews: [] };
it("distinguishes an editorial outage and truncated results from a genuine empty page", async () => {
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ success: true, data: { ...empty, total: 1 } }))
    .mockResolvedValueOnce(Response.json({ success: true, data: empty })));
  await expect(getAllEditorialReviews()).rejects.toThrow();
  await expect(getAllEditorialReviews()).rejects.toThrow();
  await expect(getAllEditorialReviews()).resolves.toEqual(empty);
});
