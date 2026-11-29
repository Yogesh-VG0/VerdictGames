// The publisher must independently prove the complete validity interval,
// including membership, order, card presentation and visibility certificate.
export function createPreparedCataloguePage(entry, { admit, permits, clock = Date.now }) {
  if (!/^[a-f0-9]{64}$/.test(entry.generation) || !/^[a-f0-9]{64}$/.test(entry.manifestSha256) ||
      !Number.isSafeInteger(entry.from) || !Number.isSafeInteger(entry.until) || entry.until <= entry.from ||
      !(entry.bytes instanceof Uint8Array) || entry.bytes.length === 0 || entry.bytes.length > 384 * 1024) {
    throw new TypeError("Invalid prepared catalogue page.");
  }
  const { bytes, from, until, key, generation, manifestSha256 } = entry;
  const live = () => {
    const now = clock();
    return now >= from && now < until;
  };
  return async (requestKey, bindingGeneration, bindings) => {
    if (key !== requestKey || generation !== bindingGeneration || !live()) return null;
    try {
      if (await permits(generation, manifestSha256, bindings) && await admit(generation, bindings) && live() &&
          await permits(generation, manifestSha256, bindings) && live()) {
        return new Response(bytes, { headers: { "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex, nofollow" } });
      }
    } catch {
      // Dependencies may have committed a permit before disconnecting.
    }
    return Response.json({ success: false, error: "Catalogue temporarily unavailable" },
      { status: 503, headers: { "Cache-Control": "private, no-store", "Retry-After": "60" } });
  };
}
