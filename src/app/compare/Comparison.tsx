"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { compareGames } from "@/lib/api";
import { comparisonSlug } from "./comparison-slug";
import ComparisonPicker from "./ComparisonPicker";
import { cn } from "@/lib/utils";
import { displaySteamReviewEvidence, verdictConfidencePercent } from '@/lib/utils/scoring';
import { formatReviewedSteamModes } from '@/lib/utils/reviewed-discovery-modes.mjs';
import { formatReleaseTiming, resolveReleaseTiming } from "@/lib/utils/release-timing";
import ScoreRing from "@/components/ui/ScoreRing";
import VerdictBadge from "@/components/ui/VerdictBadge";
import PixelBadge from "@/components/ui/PixelBadge";
import { OrientedCardImage } from "@/components/CatalogueCardArtwork";
import type { Game } from "@/lib/types";
import { Gamepad2 } from "lucide-react";
import SteamObservationTime from "@/components/SteamObservationTime";

const playerNumber = new Intl.NumberFormat('en');

function compareRelease(game: Game) {
  return formatReleaseTiming(resolveReleaseTiming(game.releaseDate, {
    evidence: game.releaseTiming,
    tba: game.releaseDateTba,
    upcoming: game.releaseStatus === "upcoming",
  }));
}

function CompareSteamEvidence({ evidence }: { evidence: ReturnType<typeof displaySteamReviewEvidence> }) {
  if (!evidence?.count) return <>—</>;
  return (
    <>
      {evidence.percent != null ? <span className="tabular-nums">{evidence.percent}%</span> : <span className="text-xs text-secondary">Rate unavailable</span>}
      <span className="block text-xs font-normal text-secondary">{playerNumber.format(evidence.count)} Steam reviews</span>
    </>
  );
}

function Confidence({ game }: { game: Game }) {
  const percent = verdictConfidencePercent(game);
  if (percent == null) return <>—</>;
  return (
    <>
      <span className="tabular-nums">{percent}%</span>
      {(game.confidence ?? 0) < 0.3 && <span className="block text-xs font-normal text-secondary">Limited evidence</span>}
    </>
  );
}

function CompareSteamPlayers({ game }: { game: Game }) {
  const count = game.currentPlayers;
  if (count == null || !Number.isSafeInteger(count) || count < 0) return <>—</>;

  return (
    <>
      <span className="tabular-nums">{playerNumber.format(count)}</span>
      <span className="block text-xs font-normal text-secondary">
        <SteamObservationTime observedAt={game.playersUpdatedAt} fallback="Time unavailable" />
      </span>
    </>
  );
}

function CompareCell({ label, v1, v2, higher = "none" }: {
  label: string;
  v1: React.ReactNode;
  v2: React.ReactNode;
  higher?: "left" | "right" | "none";
}) {
  return (
    <div className="grid grid-cols-2 gap-2 py-3 border-b border-border last:border-0 items-center sm:grid-cols-[1fr_11rem_1fr]">
      <div className="col-span-2 text-center text-xs font-semibold text-secondary sm:col-span-1 sm:col-start-2 sm:row-start-1">
        {label}
      </div>
      <div className={cn(
        "min-w-0 [overflow-wrap:anywhere] text-center text-sm font-medium sm:col-start-1 sm:row-start-1 sm:pr-2",
        higher === "left" ? "text-accent" : "text-foreground"
      )}>
        <span className="sr-only">First game, </span>{v1}
      </div>
      <div className={cn(
        "min-w-0 [overflow-wrap:anywhere] text-center text-sm font-medium sm:col-start-3 sm:row-start-1 sm:pl-2",
        higher === "right" ? "text-accent" : "text-foreground"
      )}>
        <span className="sr-only">Second game, </span>{v2}
      </div>
    </div>
  );
}

function scoreHigher(a?: number, b?: number): "left" | "right" | "none" {
  if (a == null || b == null) return "none";
  if (a > b) return "left";
  if (b > a) return "right";
  return "none";
}

function price(game: Game) {
  if (game.isFree) return "Free";
  if (game.priceCurrent == null || !/^[A-Z]{3}$/.test(game.priceCurrency ?? "")) return "—";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: game.priceCurrency, currencyDisplay: "code" })
    .format(game.priceCurrent / 100);
}

function Poster({ game }: { game: Game }) {
  return (
    <Link href={`/game/${game.slug}`} prefetch={false} aria-label={`View ${game.title}`}
      className="group relative mx-auto block catalogue-poster-frame w-full max-w-28 overflow-hidden rounded-xl border border-border bg-surface-2 sm:max-w-36">
      {game.coverImage ? (
        <OrientedCardImage image={game.coverImage} layout="portrait" priority sizes="(min-width: 640px) 144px, 112px" />
      ) : (
        <div className="grid h-full place-items-center text-secondary"><Gamepad2 className="size-8" /></div>
      )}
    </Link>
  );
}

export default function Comparison() {
  const params = useSearchParams();
  const valid = (name: string) => {
    const [slug, ...extra] = params.getAll(name);
    return slug && !extra.length && comparisonSlug.test(slug) ? slug : "";
  };
  const g1 = valid("g1");
  const second = valid("g2");
  const duplicate = !!g1 && g1 === second;
  const g2 = duplicate ? "" : second;
  const invalid = (params.has("g1") && !g1) || (params.has("g2") && !second);
  const selected = !!(g1 || g2);
  const comparison = useQuery({
    queryKey: ["compare-page", g1, g2],
    queryFn: ({ signal }) => compareGames(g1 || g2, g2 || g1, signal),
    enabled: selected,
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  const loading = selected && (comparison.isPending || comparison.isFetching);
  const failed = comparison.isError && !loading;
  const result = !loading && !failed ? comparison.data : null;
  const game1 = g1 && result?.game1;
  const game2 = g2 && result?.game2;
  const single = game1 || game2;

  return (
    <>
      {loading && <p role="status" className="text-center text-sm">Loading comparison...</p>}
      <ComparisonPicker g1={g1} g2={g2} first={game1 ? game1.title : undefined} second={game2 ? game2.title : undefined} failed={failed} retry={() => void comparison.refetch()} />
      {invalid && <p role="alert" className="text-center text-sm">Invalid comparison link. Search for the missing game.</p>}
      {duplicate && <p role="status" className="text-center text-sm">Both selections were the same. Choose a different second game.</p>}
      {!loading && !failed && selected && !result && <p role="status" className="text-center text-sm">One or more games are unavailable. Remove a selection or search again.</p>}
      {game1 && game2 ? <Evidence game1={game1} game2={game2} /> : single ? (
        <section aria-label="Selected comparison game" className="space-y-3 py-3 text-center">
          <Poster game={single} />
          <h2 className="text-lg font-bold [overflow-wrap:anywhere]">{single.title}</h2>
          <p className="text-sm text-secondary">Choose a {g1 ? "second" : "first"} game above to compare.</p>
        </section>
      ) : !g1 && !g2 && (
        <div className="mx-auto max-w-sm space-y-2 py-6 text-center text-sm text-secondary">
          <p>Choose two games to compare Verdict scores, supported platforms, prices and player activity.</p>
          <Link href="/explore" prefetch={false} className="inline-flex min-h-11 items-center font-semibold text-accent hover:underline">Explore games</Link>
        </div>
      )}
    </>
  );
}

function Evidence({ game1, game2 }: { game1: Game; game2: Game }) {
  const leftSteam = displaySteamReviewEvidence(game1);
  const rightSteam = displaySteamReviewEvidence(game2);
  const leftModes = formatReviewedSteamModes(game1);
  const rightModes = formatReviewedSteamModes(game2);
  const games = [game1, game2];
  const columns = "grid grid-cols-2 gap-2 text-center sm:gap-x-[12rem]";

  return (
    <div className="rounded-2xl border border-border bg-surface px-2 pt-4 sm:px-6 sm:pt-6">
      <div className={columns}>
        {games.map(game => <Poster game={game} key={game.id} />)}
      </div>
      <div className={cn(columns, "[@media(min-height:32rem)]:sticky top-[57px] z-20 items-center border-b border-border bg-surface py-2")}>
        {games.map(game => (
          <h2 key={game.id} className="min-w-0 text-base font-bold leading-tight [overflow-wrap:anywhere] sm:text-lg">
            <Link href={`/game/${game.slug}`} prefetch={false} className="inline-flex min-h-9 items-center hover:text-accent">{game.title}</Link>
          </h2>
        ))}
      </div>
      <div className={cn(columns, "border-b border-border py-3")}>
        {games.map(game => (
          <section key={game.id} aria-label={`Verdict for ${game.title}`} className="flex min-w-0 flex-col items-center justify-center gap-2">
            {game.score > 0 && !game.isProvisional && <ScoreRing score={game.score} size={56} />}
            <VerdictBadge label={game.verdictLabel} className="max-w-full tracking-normal [overflow-wrap:anywhere]" />
          </section>
        ))}
      </div>
      <CompareCell label="Review confidence" v1={<Confidence game={game1} />} v2={<Confidence game={game2} />} />
      <p className="border-b border-border py-2 text-center text-xs text-secondary">
        Confidence reflects the volume and source coverage of available ratings.{' '}
        <Link href="/about#scoring" prefetch={false} className="text-accent underline underline-offset-2">How Verdict scores work</Link>
      </p>
      <CompareCell
        label="Developer"
        v1={game1.developer || "—"}
        v2={game2.developer || "—"}
      />
      <CompareCell label="Publisher" v1={game1.publisher || "—"} v2={game2.publisher || "—"} />
      <CompareCell
        label="Release"
        v1={compareRelease(game1)}
        v2={compareRelease(game2)}
      />
      <CompareCell
        label="Genres"
        v1={game1.genres.join(", ") || "—"}
        v2={game2.genres.join(", ") || "—"}
      />
      <CompareCell
        label={leftSteam?.percent != null || rightSteam?.percent != null ? "Positive Steam reviews" : "Steam reviews"}
        v1={<CompareSteamEvidence evidence={leftSteam} />}
        v2={<CompareSteamEvidence evidence={rightSteam} />}
        higher={scoreHigher(leftSteam?.percent ?? undefined, rightSteam?.percent ?? undefined)}
      />
      <CompareCell
        label="IGDB critic rating"
        v1={game1.igdbRating ? Math.round(game1.igdbRating).toString() : "—"}
        v2={game2.igdbRating ? Math.round(game2.igdbRating).toString() : "—"}
        higher={scoreHigher(game1.igdbRating, game2.igdbRating)}
      />
      <CompareCell
        label="Reviews used in scoring"
        v1={game1.reviewCount.toLocaleString("en-US")}
        v2={game2.reviewCount.toLocaleString("en-US")}
      />
      <CompareCell
        label="Last Steam player count"
        v1={<CompareSteamPlayers game={game1} />}
        v2={<CompareSteamPlayers game={game2} />}
      />
      <CompareCell
        label="Price"
        v1={price(game1)}
        v2={price(game2)}
      />
      <CompareCell
        label="Monetization"
        v1={<PixelBadge variant={game1.monetization === "Paid" ? "success" : "accent"} size="sm">{game1.monetization}</PixelBadge>}
        v2={<PixelBadge variant={game2.monetization === "Paid" ? "success" : "accent"} size="sm">{game2.monetization}</PixelBadge>}
      />
      <CompareCell
        label="Platforms"
        v1={game1.platforms.join(", ") || "—"}
        v2={game2.platforms.join(", ") || "—"}
      />
      {(leftModes || rightModes) && (
        <CompareCell label="Verified Steam modes" v1={leftModes || "Unverified"} v2={rightModes || "Unverified"} />
      )}
      {(game1.hltbMain || game2.hltbMain) && (
        <CompareCell
          label="Main story (HLTB)"
          v1={game1.hltbMain ? `${game1.hltbMain}h` : "—"}
          v2={game2.hltbMain ? `${game2.hltbMain}h` : "—"}
        />
      )}
    </div>
  );
}
