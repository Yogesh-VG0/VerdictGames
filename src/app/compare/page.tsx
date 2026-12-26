import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { comparisonSlug, readComparison, readComparisonPoster } from "./read-comparison";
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
import { Swords, Gamepad2 } from "lucide-react";
import GradientText from "@/components/ui/GradientText";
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

function Poster({ game }: { game: Pick<Game, "slug" | "title" | "coverImage"> }) {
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

type Params = Record<string, string | string[] | undefined>;

export default async function ComparePage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const valid = (slug: Params[string]) => typeof slug === "string" && comparisonSlug.test(slug) ? slug : "";
  const g1 = valid(params.g1);
  const duplicate = !!g1 && g1 === params.g2;
  const g2 = duplicate ? "" : valid(params.g2);
  const invalid = (params.g1 != null && !g1) || (!duplicate && params.g2 != null && !g2);
  let result = null;
  let single = null;
  let failed = false;
  if (g1 || g2) {
    try {
      if (g1 && g2) result = await readComparison(g1, g2);
      else single = await readComparisonPoster(g1 || g2);
    } catch (error) {
      unstable_rethrow(error);
      failed = true;
    }
  }
  const game1 = result?.games.game1;
  const game2 = result?.games.game2;

  return (
    <div className="mx-auto max-w-4xl space-y-4 px-4 py-4 sm:space-y-6 sm:py-7">
      <h1 className="flex items-center justify-center gap-2 text-2xl font-bold md:text-3xl">
        <Swords aria-hidden="true" className="size-6 text-sky-500" />
        <GradientText text="Compare games" gradient="linear-gradient(90deg, #0ea5e9 0%, #38bdf8 25%, #7dd3fc 50%, #38bdf8 75%, #0ea5e9 100%)" />
      </h1>
      <ComparisonPicker g1={g1} g2={g2} first={g1 ? (game1 ?? single)?.title : undefined} second={g2 ? (game2 ?? single)?.title : undefined} failed={failed} />
      {invalid && <p role="alert" className="text-center text-sm">Invalid comparison link. Search for the missing game.</p>}
      {duplicate && <p role="status" className="text-center text-sm">Both selections were the same. Choose a different second game.</p>}
      {!failed && (g1 || g2) && !result && !single && <p role="status" className="text-center text-sm">One or more games are unavailable. Remove a selection or search again.</p>}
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
    </div>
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
