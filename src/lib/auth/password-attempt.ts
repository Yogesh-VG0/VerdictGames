type AuthResult = { error: { status?: number; code?: string; message: string } | null };

// Supabase is the enforcement boundary. This guard only suppresses duplicate
// form submissions and backs off after an explicit provider refusal.
export function passwordAttemptGate() {
  let pending = false;
  let retryAt = 0;
  return async (request: () => Promise<AuthResult>, now = Date.now) => {
    if (pending) return 'pending' as const;
    if (now() < retryAt) return 'throttled' as const;
    pending = true;
    try {
      const { error } = await request();
      if (error?.status === 429 || error?.code === 'over_request_rate_limit') {
        retryAt = now() + 60_000;
        return 'throttled' as const;
      }
      return error;
    } finally {
      pending = false;
    }
  };
}
