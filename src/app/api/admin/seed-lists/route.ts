import { jsonError, jsonPrivateOk as jsonOk } from "@/lib/api/response";
import { requireAdmin } from "@/lib/admin";
import { getEditorialSeedSummaries } from "@/lib/admin/seedEditorialLists";
import { loadPublicListSummaries } from "@/lib/services/lists";

export async function POST() {
  const { error: authErr } = await requireAdmin();
  if (authErr) return authErr;

  return jsonError("Use the protected Scheduled Maintenance workflow to preview and apply one editorial list.", 409);
}

export async function GET() {
  const { error } = await requireAdmin();
  if (error) return error;

  try {
    const { items } = await loadPublicListSummaries(1, undefined, 'editorial');
    const counts = new Map(items.map(list => [list.slug, list.gameCount]));
    return jsonOk({ lists: getEditorialSeedSummaries().map(list => ({ ...list, count: counts.get(list.slug) ?? 0 })) });
  } catch {
    return jsonError("The editorial list preview is temporarily unavailable.", 503);
  }
}
