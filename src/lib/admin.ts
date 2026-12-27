/**
 * VERDICT.GAMES — Admin Access Control
 *
 * Require a verified session and the current private profile role.
 */

import { getCurrentUser, MissingProfileError } from "./supabase/auth";
import { jsonError, jsonUnavailable } from "./api/response";

/**
 * Checks if the current request is from an admin user.
 * Returns the user if admin, or a JSON error response.
 */
export async function requireAdmin() {
  let user;
  try {
    user = await getCurrentUser({ strict: true });
  } catch (error) {
    if (error instanceof MissingProfileError) {
      return { user: null, error: jsonError("Forbidden: admin access required", 403) };
    }
    return { user: null, error: jsonUnavailable("Administrator verification temporarily unavailable") };
  }

  if (!user) {
    return { user: null, error: jsonError("Not authenticated", 401) };
  }

  if (user.role !== "admin") {
    return { user: null, error: jsonError("Forbidden: admin access required", 403) };
  }

  return { user, error: null };
}
