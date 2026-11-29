import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { PATCH } from "@/app/api/admin/games/[id]/route";

const state = vi.hoisted(() => ({
  id: "00000000-0000-4000-8000-000000000101",
  actor: "00000000-0000-4000-8000-000000000102",
  game: { slug: "test-game", title: "Test Game", updated_at: "2026-11-29T00:00:00.123456+00:00", score: 1 },
  updateError: null as string | null,
  directWrites: 0,
  audit: vi.fn(),
}));

vi.mock("@/lib/admin", () => ({
  requireAdmin: async () => ({ user: { profileId: state.actor }, error: null }),
}));
vi.mock("@/lib/db/mappers", () => ({ mapGameRow: (game: unknown) => game }));
vi.mock("@/lib/supabase/server", () => ({
  getServerSupabase: () => ({
    from(table: string) {
      if (table === "admin_audit_log") return { insert: state.audit };
      let pending: Partial<typeof state.game> | undefined;
      const filters: Record<string, string> = {};
      const query = {
        update(values: Partial<typeof state.game>) { pending = values; return query; },
        eq(field: string, value: string) { filters[field] = value; return query; },
        select() { return query; },
        async maybeSingle() {
          if (!pending) return { data: { ...state.game } };
          state.directWrites++;
          expect(filters).toEqual({ id: state.id, slug: state.game.slug, updated_at: state.game.updated_at });
          if (state.updateError) return { error: { code: state.updateError }, data: null };
          Object.assign(state.game, pending);
          return { data: state.game };
        },
      };
      return query;
    },
  }),
}));

let revision: string;
function edit(body: object) {
  return PATCH(new NextRequest("https://verdict.invalid/api/admin/games/" + state.id, {
    method: "PATCH", headers: { "X-Verdict-Game-Revision": revision }, body: JSON.stringify(body),
  }), { params: Promise.resolve({ id: state.id }) });
}

beforeEach(() => {
  state.game = { slug: "test-game", title: "Test Game", updated_at: "2026-11-29T00:00:00.123456+00:00", score: 1 };
  revision = state.game.slug + ":" + state.game.updated_at;
  state.updateError = null;
  state.directWrites = 0;
  state.audit.mockClear();
  vi.stubEnv("CATALOGUE_SOURCE_MUTATION_GUARD", "1");
  vi.stubEnv("CATALOGUE_SOURCE_MUTATION_ORIGIN", "https://bridge.invalid");
  vi.stubEnv("CATALOGUE_SOURCE_MUTATION_PROOF", "a".repeat(64));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("keeps ordinary edits and database timeouts off the coordinator", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  expect((await edit({ score: 2 })).status).toBe(200);
  expect(state.audit).toHaveBeenCalledTimes(1);
  state.updateError = "57014";
  expect((await edit({ score: 3 })).status).toBe(500);
  expect(fetch).not.toHaveBeenCalled();
});

it("recovers the same guarded command after a lost response without writing twice", async () => {
  state.updateError = "VG001";
  const fetch = vi.fn(async (_url: URL, init: RequestInit) => {
    const command = JSON.parse(String(init.body));
    expect(command.rows[0].expectedUpdatedAt).toBe("2026-11-29T00:00:00.123456+00:00");
    if (!command.existingOnly) {
      state.game.title = "Corrected Game";
      state.game.updated_at = "2026-11-29T00:00:01.123456+00:00";
      return new Response(null, { status: 503 });
    }
    return Response.json({ success: true, commandId: command.id, publicationPending: true,
      affected: [{ id: state.id, slug: state.game.slug, title: state.game.title }] });
  });
  vi.stubGlobal("fetch", fetch);
  expect((await edit({ title: "Corrected Game" })).status).toBe(503);
  const response = await edit({ title: "Corrected Game" });
  expect(response.status).toBe(200);
  expect(state.directWrites).toBe(1);
  expect(state.audit).not.toHaveBeenCalled();
  const commands = fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)));
  expect(commands[0].id).toBe(commands[1].id);
  expect(commands.map(command => command.existingOnly)).toEqual([false, true]);
});
