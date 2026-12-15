/**
 * VERDICT.GAMES — Admin: Backfill Prices
 *
 * POST /api/admin/backfill-prices
 *
 * Re-fetches pricing from Steam (with cc=us) for all games that have a
 * steam_app_id. Fixes stale currency data from before the cc=us fix.
 *
 * Processes in chunks to stay within Vercel's timeout.
 * Idempotent — safe to run multiple times.
 */

import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabase/server";
import { requireAdmin } from "@/lib/admin";
import { steamOffer } from "@/lib/external/steam-listing.mjs";
import { getSteamAppDetails } from "@/lib/external/steam";

export async function POST(request: Request) {
  const { error: authError } = await requireAdmin();
  if (authError) return authError;

  const supabase = getServerSupabase();

  const url = new URL(request.url);
  const CHUNK = Number(url.searchParams.get("chunk") ?? 30);
  if (!Number.isInteger(CHUNK) || CHUNK < 1 || CHUNK > 30) {
    return NextResponse.json({ error: "Choose a chunk size from 1 to 30." }, { status: 400 });
  }

  // Fetch games with steam_app_id that still have non-USD currency
  const { data: games, error } = await supabase
    .from("games")
    .select("id, title, steam_app_id, price_currency, is_free, monetization, updated_at")
    .not("steam_app_id", "is", null)
    .neq("price_currency", "USD")
    // A historic low or linked offer cannot simply be relabelled as USD.
    .is("price_lowest", null)
    .is("price_deal_url", null)
    .order("id")
    .limit(CHUNK);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  if (!games || games.length === 0) {
    return NextResponse.json({
      message: "No eligible standalone Steam quotes found to update.",
      updated: 0,
    });
  }

  let updated = 0;
  let skipped = 0;
  const errors: string[] = [];

  for (const game of games) {
    try {
      if (!game.steam_app_id) {
        skipped++;
        continue;
      }

      const appData = await getSteamAppDetails(game.steam_app_id);
      const offer = steamOffer(game.steam_app_id, appData);
      if (!offer || offer.isFree !== game.is_free || game.monetization !== (offer.isFree ? "Free" : "Paid")) {
        skipped++;
        continue;
      }

      const { data: saved, error: updateError } = await supabase
        .from("games")
        .update({ price_current: offer.priceCurrent, price_currency: offer.priceCurrency })
        .eq("id", game.id)
        .eq("updated_at", game.updated_at)
        .eq("steam_app_id", game.steam_app_id)
        .eq("monetization", game.monetization)
        .eq("is_free", offer.isFree)
        .is("price_lowest", null)
        .is("price_deal_url", null)
        .select("id").maybeSingle();

      if (updateError) {
        errors.push(`${game.title}: ${updateError.message}`);
        skipped++;
      } else if (saved?.id === game.id) {
        updated++;
      } else {
        skipped++;
      }

    } catch (err) {
      errors.push(`${game.title}: ${err instanceof Error ? err.message : String(err)}`);
      skipped++;
    } finally {
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  // Count remaining games with non-USD currency
  const { count: remaining } = await supabase
    .from("games")
    .select("id", { count: "exact", head: true })
    .not("steam_app_id", "is", null)
    .neq("price_currency", "USD");

  return NextResponse.json({
    message: "Steam quote check finished.",
    updated,
    skipped,
    remaining,
    errors: errors.slice(0, 10),
  });
}
