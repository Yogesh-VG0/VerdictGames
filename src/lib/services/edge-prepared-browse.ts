import type { SearchGamesState } from "@/lib/search";
import type { Game, PaginatedResponse } from "@/lib/types";
import { createHybridCatalogueClient } from "./hybrid-catalogue-client";

export function usesEdgePreparedBrowse(state: SearchGamesState) {
  const expiresAt = Date.parse(process.env.VERDICT_EDGE_BROWSE_EXPIRES_AT ?? "");
  return process.env.VERDICT_EDGE_BROWSE_ENABLED === "true" && expiresAt > Date.now() &&
    !state.query && !state.genre && !state.year &&
    state.platform === "All" && state.monetization === "All" &&
    (state.sort === "relevance" || state.sort === "recently-added");
}

export async function readEdgePreparedBrowse(state: SearchGamesState): Promise<PaginatedResponse<Pick<Game, "id" | "slug">> | null> {
  if (!usesEdgePreparedBrowse(state)) return null;
  try {
    const origin = process.env.VERDICT_EDGE_BROWSE_ORIGIN ?? "";
    if (!/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(origin)) return null;
    const read = createHybridCatalogueClient(origin, process.env.VERDICT_EDGE_BROWSE_KEY ?? "", null);
    const response = await read(state);
    if (response.status !== 200) return null;
    const decoded = JSON.parse(new TextDecoder().decode(response.body));
    const data = decoded?.data;
    if (decoded?.success !== true || data?.page !== state.page || data?.pageSize !== 25 ||
      !Number.isSafeInteger(data.total) || data.total < 0 || !Array.isArray(data.items) ||
      typeof data.totalIsExact !== "boolean" || typeof data.hasMore !== "boolean") return null;
    const offset = (state.page - 1) * data.pageSize;
    if (data.items.length !== Math.max(0, Math.min(data.pageSize, data.total - offset)) ||
      data.hasMore !== (offset + data.items.length < data.total) ||
      !data.items.every((item: Pick<Game, "id" | "slug">) => item && typeof item.id === "string" &&
        /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(item.id) && typeof item.slug === "string" &&
        /^[a-z0-9-]{1,100}$/i.test(item.slug))) return null;
    const items: Pick<Game, "id" | "slug">[] = data.items.map(({ id, slug }: Pick<Game, "id" | "slug">) => ({ id, slug }));
    if (new Set(items.map(({ id }) => id)).size !== items.length) return null;
    return { items, page: data.page, pageSize: data.pageSize, total: data.total,
      hasMore: data.hasMore, totalIsExact: data.totalIsExact, ...(typeof data.notice === "string" && { notice: data.notice }) };
  } catch {
    return null;
  }
}
