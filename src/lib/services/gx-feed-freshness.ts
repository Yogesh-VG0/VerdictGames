// A cache hit does not renew the original provider observation.
export function publicFeedCacheControl(fetchedAt?: string | null, now = Date.now(), kind: "news" | "default" = "default") {
  const age = now - Date.parse(fetchedAt ?? "");
  const remaining = Math.floor((3_600_000 - age) / 1000);
  if (!(age >= 0 && remaining > 0)) return "no-store";
  const fresh = Math.min(kind === "news" ? 900 : 300, remaining);
  const grace = Math.min(60, remaining - fresh);
  return `public, s-maxage=${fresh}` + (grace ? `, stale-while-revalidate=${grace}` : "");
}
