import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { readCurrentIgdbInventory } from "../../../ops/igdb-evidence/collector.mjs";

const fixture = { id: "00000000-0000-4000-8000-000000000001", slug: "fixture", igdb_id: 22 };
const generation = "a".repeat(64);
function reply(games: unknown[], digest?: string) {
  const bytes = JSON.stringify({ games });
  return new Response(bytes, { headers: { "Content-Type": "application/json",
    "X-Verdict-Artifact-Sha256": digest ?? createHash("sha256").update(bytes).digest("hex"),
    "X-Verdict-Generation": generation } });
}

it("accepts only exact bytes from the certified canonical inventory", async () => {
  const result = await readCurrentIgdbInventory(async (url, init) => {
    expect(String(url)).toBe("https://www.verdict.games/catalogue-igdb.json");
    expect(init?.redirect).toBe("error");
    return reply([fixture]);
  });
  expect(result.data.games).toEqual([fixture]);
  expect(result.generation).toBe(generation);
  await expect(readCurrentIgdbInventory(async () => reply([fixture], "b".repeat(64)))).rejects.toThrow("bytes changed");
});

it("rejects ambiguous and unexpected identities instead of passing them to IGDB", async () => {
  await expect(readCurrentIgdbInventory(async () => reply([fixture, { ...fixture, slug: "other" }])))
    .rejects.toThrow("Unverified IGDB inventory identity");
  await expect(readCurrentIgdbInventory(async () => reply([{ ...fixture, private: "unrequested" }])))
    .rejects.toThrow("Unverified IGDB inventory identity");
  await expect(readCurrentIgdbInventory(async () => new Response(null, { status: 503 })))
    .rejects.toThrow("Certified IGDB inventory unavailable");
});
