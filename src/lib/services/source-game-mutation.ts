import { createHash } from "node:crypto";
import type { getServerSupabase } from "@/lib/supabase/server";
import type { GameRow } from "@/lib/supabase/types";

const endpoint = "/internal/source/game-mutation";
export const sourceMutationUuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const sourceMutationSlug = /^[a-z0-9-]{1,100}$/;

type Target = { gameId: string; expectedSlug: string };
type Mutation = { id: string; actorId: string } & (
  | { action: "delete"; rows: [Target] }
  | { action: "patch"; existingOnly: boolean; rows: [Target & {
      expectedUpdatedAt: string; patch: Record<string, unknown>; reason: string | null;
    }] }
);

export async function dispatchSourceGameMutation(command: Mutation) {
  const proof = process.env.CATALOGUE_SOURCE_MUTATION_PROOF ?? "";
  const configured = process.env.CATALOGUE_SOURCE_MUTATION_ORIGIN;
  try {
    const origin = new URL(configured ?? "");
    if (origin.protocol !== "https:" || origin.origin !== configured || !/^[a-f0-9]{64}$/.test(proof)) {
      return { status: 503 } as const;
    }
    const result = await fetch(new URL(endpoint, origin), {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(6000),
      headers: { Authorization: "Bearer " + proof, "Content-Type": "application/json" },
      body: JSON.stringify(command),
    });
    if (!result.ok) {
      await result.body?.cancel();
      if (result.status === 409) return { status: 409 } as const;
      if (command.action === "patch" && command.existingOnly && result.status === 404) return { status: 404 } as const;
      return { status: 503 } as const;
    }
    const receipt = await result.json();
    const affected = receipt?.affected;
    const [target] = command.rows;
    if (receipt?.success !== true || receipt.commandId !== command.id || receipt.publicationPending !== true ||
        !Array.isArray(affected) || affected.length !== 1 || affected[0]?.id !== target.gameId ||
        affected[0]?.slug !== target.expectedSlug || typeof affected[0]?.title !== "string") {
      return { status: 503 } as const;
    }
    return { status: 200, affected: { slug: target.expectedSlug, title: affected[0].title as string } } as const;
  } catch {
    return { status: 503 } as const;
  }
}

export async function updateGuardedGame(
  db: ReturnType<typeof getServerSupabase>,
  gameId: string,
  actorId: string,
  expected: Pick<GameRow, "slug" | "updated_at">,
  observed: Pick<GameRow, "slug" | "updated_at">,
  patch: Record<string, unknown>,
  reason: string | null,
) {
  const { slug: expectedSlug, updated_at: expectedUpdatedAt } = expected;
  if (!sourceMutationSlug.test(expectedSlug) || expectedUpdatedAt.length > 40 ||
      !Number.isFinite(Date.parse(expectedUpdatedAt)) || !sourceMutationUuid.test(gameId) || !sourceMutationUuid.test(actorId)) {
    return { status: 409 } as const;
  }
  let existingOnly = observed.slug !== expectedSlug || observed.updated_at !== expectedUpdatedAt;
  if (!existingOnly) {
    const { data, error } = await db.from("games").update(patch as Partial<GameRow>).eq("id", gameId)
      .eq("slug", expectedSlug).eq("updated_at", expectedUpdatedAt).select("*").maybeSingle();
    if (error && error.code !== "VG001") return { status: 500 } as const;
    if (!error && data) return { status: 200, game: data as GameRow, guarded: false } as const;
    existingOnly = !error;
  }
  const target = { gameId, expectedSlug, expectedUpdatedAt, patch, reason };
  // Keep the same identity for the same edit, including after lost ACKs.
  const hex = createHash("sha256").update(JSON.stringify(["game-admin-patch", actorId, target])).digest("hex");
  const commandId = [hex.slice(0, 8), hex.slice(8, 12), "8" + hex.slice(13, 16),
    "8" + hex.slice(17, 20), hex.slice(20, 32)].join("-");
  const result = await dispatchSourceGameMutation({ id: commandId, actorId, action: "patch", existingOnly, rows: [target] });
  if (result.status === 404 || result.status === 409) return { status: 409 } as const;
  if (result.status === 200) return { status: 200, game: null, guarded: true } as const;
  return { status: 503 } as const;
}
