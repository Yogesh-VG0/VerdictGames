import { readLibraryStats } from "./library-stats.mjs";
import { mutationAdmission } from "./mutation-admission.mjs";

// The Worker delegates identity validation, token rotation, and RLS to the
// existing Supabase project. Inject the pinned SSR cookie adapters at entry.
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const missingAuthCodes = new Set(["session_not_found", "refresh_token_not_found", "bad_jwt"]);
const statuses = new Set(["wishlist", "playing", "completed", "dropped", "paused"]);
const columns = "id,user_id,game_id,status,personal_rating,hours_played,notes,started_at,completed_at,created_at";
export const privateHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  "CDN-Cache-Control": "private, no-store",
  "Vercel-CDN-Cache-Control": "private, no-store",
  Vary: "Cookie",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "same-origin",
};

export async function boundedJson(request, maxBytes = 24_576) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Missing JSON body.");
  let total = 0;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) return JSON.parse(text + decoder.decode());
    total += chunk.value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new RangeError("Request too large.");
    }
    text += decoder.decode(chunk.value, { stream: true });
  }
}

export function requestClient({ createServerClient, parseCookieHeader, serializeCookieHeader }, cookies, headers, env) {
  const jar = new Map(parseCookieHeader(cookies).map(({ name, value }) => [name, value]));
  const secure = new URL(env.APP_ORIGIN).protocol === "https:";
  const deadline = AbortSignal.timeout(4500);
  return createServerClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
    global: { fetch(input, options) {
      return fetch(input, { ...options, redirect: "error",
        signal: options?.signal ? AbortSignal.any([options.signal, deadline]) : deadline });
    } },
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll(values) {
        for (const { name, value, options } of values) {
          if (options.maxAge === 0) jar.delete(name);
          else jar.set(name, value);
          headers.append("Set-Cookie", serializeCookieHeader(name, value, {
            ...options, path: "/", sameSite: "lax", secure,
          }));
        }
      },
    },
  });
}

export function authUnavailable(error) {
  return error && error.name !== "AuthSessionMissingError" && ![401, 403].includes(error.status)
    && !missingAuthCodes.has(error.code);
}

function mapRows(rows, cards) {
  return rows.map(row => ({
    id: row.id, userId: row.user_id, gameId: row.game_id, game: cards.get(row.game_id) ?? null,
    status: row.status, personalRating: row.personal_rating, hoursPlayed: row.hours_played, notes: row.notes,
    startedAt: row.started_at, completedAt: row.completed_at, createdAt: row.created_at,
  }));
}

export function createPrivateLibraryWorker({ createServerClient, parseCookieHeader, serializeCookieHeader, buildLibraryPatch }) {
  return {
    async fetch(request, env) {
      const headers = new Headers(privateHeaders);
      const reply = (data, status = 200) => Response.json(status < 400 ? { success: true, data } : { success: false, error: data }, { status, headers });
      const url = new URL(request.url);
      const stats = url.pathname === "/api/library/stats";
      if (url.origin !== env.APP_ORIGIN || (!stats && url.pathname !== "/api/library")) return reply("Not found.", 404);
      const methods = stats ? ["GET"] : ["GET", "POST", "DELETE"];
      if (!methods.includes(request.method)) {
        headers.set("Allow", methods.join(", "));
        return reply("Method not allowed.", 405);
      }
      const cookies = request.headers.get("Cookie") ?? "";
      if (cookies.length > 16_384) return reply("Request headers too large.", 431);
      let body;
      if (request.method !== "GET") {
        if (request.headers.get("Origin") !== env.APP_ORIGIN
          || request.headers.get("Sec-Fetch-Site") === "cross-site") return reply("Untrusted request origin.", 403);
        if (request.headers.get("Content-Type")?.split(";")[0]?.trim() !== "application/json") {
          return reply("Unsupported content type.", 415);
        }
        try {
          body = await boundedJson(request);
          if (!UUID.test(body?.gameId ?? "") || "userId" in body || "user_id" in body) return reply("Invalid game or owner.", 400);
        } catch (error) {
          return reply(error instanceof RangeError ? "Request too large." : "Invalid JSON body.", error instanceof RangeError ? 413 : 400);
        }
      }
      try {
        const db = requestClient({ createServerClient, parseCookieHeader, serializeCookieHeader }, cookies, headers, env);
        const { data: { user }, error: authError } = await db.auth.getUser();
        if (!user) {
          if (authUnavailable(authError)) return reply("Authentication is temporarily unavailable.", 503);
          return reply("Not authenticated.", 401);
        }
        const { data: owner, error: ownerError } = await db.rpc("auth_profile_id");
        if (ownerError) return reply("Library is temporarily unavailable.", 503);
        if (!UUID.test(owner ?? "")) return reply("Profile required.", 403);
        if (stats) return await readLibraryStats(db, owner, env, reply);
        const rowsWithCards = async rows => {
          let cards = new Map();
          try {
            if (env.readPublicCards) cards = await env.readPublicCards(rows.map(row => row.game_id));
          } catch {
            // Owner rows remain available when the public catalogue fails.
          }
          return mapRows(rows, cards);
        };
        const owned = () => db.from("user_games");
        const byGame = query => query.eq("user_id", owner).eq("game_id", body.gameId);
        if (request.method === "GET") {
          const status = url.searchParams.get("status");
          if (status && status !== "all" && !statuses.has(status)) return reply("Invalid status.", 400);
          let query = owned().select(columns).eq("user_id", owner).order("updated_at", { ascending: false }).limit(1000);
          if (status && status !== "all") query = query.eq("status", status);
          const { data, error } = await query;
          if (error) return reply("Library is temporarily unavailable.", 503);
          return reply(await rowsWithCards(data));
        }
        let patch;
        if (request.method === "POST") {
          try { patch = buildLibraryPatch(body); } catch { return reply("Invalid library change.", 400); }
          if (Object.keys(patch).length === 0) return reply("No library changes provided.", 400);
        }
        const admission = await mutationAdmission(db, url.pathname, request.method, headers,
          env.allowLibraryMutation && (() => env.allowLibraryMutation(owner)));
        if (admission === 429) return reply("Too many requests. Please try again later.", 429);
        if (admission !== 200) return reply("Library mutations temporarily unavailable.", 503);
        if (request.method === "DELETE") {
          const { error } = await byGame(owned().delete());
          return error ? reply("Library is temporarily unavailable.", 503) : reply({ removed: true });
        }
        const update = () => byGame(owned().update(patch)).select(columns).maybeSingle();
        let result = await update();
        if (!result.error && !result.data) {
          result = await owned().insert({ user_id: owner, game_id: body.gameId, status: "wishlist", ...patch }).select(columns).single();
          if (result.error?.code === "23505") result = await update();
        }
        if (result.error?.code === "23503") return reply("Unknown game.", 404);
        if (result.error || !result.data) return reply("Library is temporarily unavailable.", 503);
        return reply((await rowsWithCards([result.data]))[0]);
      } catch {
        return reply("Library is temporarily unavailable.", 503);
      }
    },
  };
}
