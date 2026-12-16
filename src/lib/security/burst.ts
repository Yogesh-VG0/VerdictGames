// ── Rate limit configuration ──

// A common duration keeps the oldest insertion first to expire.
export const WINDOW_SECONDS = 60;

interface RateLimitConfig {
  /** Max requests in the window */
  limit: number;
}

/** Default: generous read limit */
const DEFAULT_LIMIT: RateLimitConfig = { limit: 60 };

/** Stricter limit for write/mutating endpoints */
const WRITE_LIMIT: RateLimitConfig = { limit: 20 };

/** Very strict limit for auth-related endpoints */
const AUTH_LIMIT: RateLimitConfig = { limit: 10 };

/** Strict limit for expensive operations (ingest, batch) */
const INGEST_LIMIT: RateLimitConfig = { limit: 5 };

// Map path prefixes to rate limit configs
export function getConfigForPath(pathname: string, method: string): RateLimitConfig {
  // Auth endpoints — strictest
  if (pathname.startsWith("/api/auth/")) return AUTH_LIMIT;

  // Ingest/batch — very expensive
  if (pathname.startsWith("/api/ingest/")) return INGEST_LIMIT;

  // Cron endpoints — already secret-protected, but limit anyway
  if (pathname.startsWith("/api/cron/")) return INGEST_LIMIT;

  // Admin writes
  if (pathname.startsWith("/api/admin/") && method !== "GET") return WRITE_LIMIT;

  // User write operations
  if (method === "POST" || method === "PATCH" || method === "PUT" || method === "DELETE") {
    return WRITE_LIMIT;
  }

  // Everything else (reads)
  return DEFAULT_LIMIT;
}

// ── Bounded fixed-window burst store ──

interface WindowEntry {
  count: number;
  resetAt: number; // epoch ms
}

const store = new Map<string, WindowEntry>();
const MAX_ENTRIES = 10000;

// Periodic cleanup to prevent memory leaks (every 5 minutes)
const CLEANUP_INTERVAL_MS = 5 * 60 * 1000;
let lastCleanup = Date.now();

function cleanup() {
  const now = Date.now();
  if (now - lastCleanup < CLEANUP_INTERVAL_MS) return;
  lastCleanup = now;
  for (const [key, entry] of store) {
    if (now > entry.resetAt) {
      store.delete(key);
    }
  }
}

export function checkRateLimit(
  key: string,
  config: RateLimitConfig
): { allowed: boolean; remaining: number; resetAt: number } {
  const now = Date.now();
  cleanup();

  const entry = store.get(key);

  if (!entry || now > entry.resetAt) {
    // Renewed buckets move to the back. Under saturation inspect only the
    // oldest bucket, never evict a live counter or scan 10,000 keys per miss.
    if (entry) store.delete(key);
    if (store.size >= MAX_ENTRIES) {
      const oldest = store.entries().next().value;
      if (!oldest || oldest[1].resetAt > now) {
        return { allowed: false, remaining: 0, resetAt: now + 1000 };
      }
      store.delete(oldest[0]);
    }
    // New window
    const resetAt = now + WINDOW_SECONDS * 1000;
    store.set(key, { count: 1, resetAt });
    return { allowed: true, remaining: config.limit - 1, resetAt };
  }

  // Existing window
  entry.count++;
  if (entry.count > config.limit) {
    return { allowed: false, remaining: 0, resetAt: entry.resetAt };
  }

  return {
    allowed: true,
    remaining: config.limit - entry.count,
    resetAt: entry.resetAt,
  };
}
