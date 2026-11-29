export function gameApiFailureReason(error: unknown) {
  const code = typeof error === "object" && error && "code" in error ? error.code : undefined;
  if (code === "57014") return "database-query-cancelled";
  if (typeof code === "string" && (/^08/.test(code) || /^PGRST00[0-3]$/.test(code))) {
    return "database-unavailable";
  }
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) return "deadline";
  return "dependency-failure";
}
