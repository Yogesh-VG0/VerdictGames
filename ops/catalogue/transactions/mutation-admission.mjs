export async function mutationAdmission(db, route, method, headers, isolatedAdmission) {
  if (isolatedAdmission) return await isolatedAdmission() === true ? 200 : 503;
  const { data, error } = await db.rpc("consume_transaction_mutation", { p_route: route, p_method: method }).single();
  const resetAt = Date.parse(data?.reset_at ?? "");
  if (error || typeof data?.allowed !== "boolean" || !Number.isFinite(resetAt)
    || !Number.isInteger(data.remaining) || data.remaining < 0 || data.remaining > 19) return 503;
  headers.set("X-RateLimit-Limit", "20");
  headers.set("X-RateLimit-Remaining", String(data.remaining));
  headers.set("X-RateLimit-Reset", String(Math.ceil(resetAt / 1000)));
  if (data.allowed) return 200;
  headers.set("Retry-After", String(Math.max(1, Math.ceil((resetAt - Date.now()) / 1000))));
  return 429;
}
