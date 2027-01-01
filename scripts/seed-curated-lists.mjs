#!/usr/bin/env node

/**
 * VERDICT.GAMES — Seed Curated Lists
 *
 * Generates 22 orthogonal editorial lists from existing game metadata.
 * Run manually or scheduled via GitHub Actions (daily at 02:23 UTC):
 *   node scripts/seed-curated-lists.mjs
 *
 * Overlap rules enforced:
 *  - No game appears in more than 3 lists globally
 *  - Any two lists must be at least 50% different (pairwise Jaccard check)
 *
 * Scoring: All queries use confidence-weighted score ordering
 *   CWS = (score * review_count + 75 * 200) / (review_count + 200)
 *   This prevents low-review games with inflated raw scores from dominating.
 *
 * Lists (22 total):
 *  1. Best Recent Single-Player RPGs      12. Best Platformers
 *  2. Best Co-op Games Right Now           13. Best Roguelikes & Roguelites
 *  3. Best Recent Horror Games             14. Critically Acclaimed in 2024
 *  4. Best Strategy & Builder Games        15. Best Multiplayer Experiences
 *  5. Best Story-Driven Adventures         16. Survival Horror Essentials
 *  6. Best Indie Games Under 20 Hours      17. Best Strategy Games
 *  7. Best Competitive Multiplayer Games   18. Top Open World Adventures
 *  8. Most Wanted Upcoming <year> Games    19. Essential Metroidvanias
 *  9. Best Deckbuilders & Turn-Based       20. Hidden Indie Gems
 * 10. Hidden Gems Since 2024               21. Cozy Games to Unwind With
 * 11. Sci-Fi Epics                         22. Best Action RPGs of All Time
 */

import { buildSeedHash, publishManagedList } from './lib/curated-publisher.mjs';
import { nextRegularCuratedList, readCuratedCandidateWindow } from './lib/curated-candidate-window.mjs';
import { chooseRegularCuratedPlacements, matchesReviewedEdition, reviewedCandidates, reviewedOrder, readAutomaticCuratedPlacements, readCuratedAppearanceCounts,
  refreshSharedCuratedCandidates } from './lib/shared-curated-candidates.mjs';
import { ANNUAL_LIST_TARGET, annualReleaseTiming, compareEditorialGames, editorialAnticipation, editorialExclusion, EDITORIAL_GAME_COLUMNS, EDITORIAL_UPCOMING_SNAPSHOT_KEY, matchesEditorialAnticipation, RETIRED_COLLECTIONS, selectEditorialIds } from "../src/lib/utils/editorial-eligibility.mjs";
import { startRun, finishRun, acquireLock, releaseLock, isInfrastructureDbError } from './lib/scheduler-logger.mjs';
import { connectDb, closeDb } from './lib/db-connect.mjs';
import { isFreshSlot } from '../ops/maintenance-cron/slots.mjs';

try {
  const { readFileSync } = await import("fs");
  const env = readFileSync(".env", "utf8");
  for (const line of env.split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i === -1) continue;
    const key = t.slice(0, i).trim();
    if (!process.env[key]) process.env[key] = t.slice(i + 1).trim();
  }
} catch { /* Use process environment variables. */ }

const preview = process.argv.includes("--preview");
const hosted = process.argv.includes("--hosted-bounded");
const slot = process.env.AUTOMATIC_SLOT;
const requested = hosted && process.env.CURATED_LIST;
const entries = requested && process.env.CURATED_ENTRIES;
if (entries && (!/^[a-z0-9-]{1,100}:[1-9]\d{0,9}(?:,[a-z0-9-]{1,100}:[1-9]\d{0,9}){0,3}$/.test(entries) ||
    /^most-wanted-/.test(requested))) throw new Error("Invalid reviewed managed-list placements");
if (hosted && !requested && !isFreshSlot(slot)) throw new Error("Managed list maintenance requires a fresh owned slot");
const sql = connectDb("seed-curated-lists");
const read = (query, publicGames = false) => hosted ? sql.begin("read only", async tx => {
  await tx`SET LOCAL lock_timeout='250ms'`;
  await tx`SET LOCAL statement_timeout='1200ms'`;
  await tx`SET LOCAL transaction_timeout='4500ms'`;
  if (publicGames) await tx`SET LOCAL ROLE anon`;
  return query(tx);
}) : query(sql);
const writeCurationCheckpoint = query => sql.begin(async tx => {
  await tx`SET LOCAL lock_timeout='250ms'`;
  await tx`SET LOCAL statement_timeout='1200ms'`;
  await tx`SET LOCAL transaction_timeout='4500ms'`;
  return query(tx);
});

function yearsAgoISO(years) {
  const d = new Date();
  d.setFullYear(d.getFullYear() - years);
  return d.toISOString().slice(0, 10);
}


// Define list blueprints — each contains SQL criteria to pick games
// ── Overlap enforcement ──
// Rule 1: No game in more than 2 lists globally.
// Rule 2: Any two lists must be ≥ 50% different (Jaccard dissimilarity).
const gameAppearanceCount = new Map();
const usedCoverImages = new Set(); // Track cover images to avoid duplicates across lists

// Minimum review counts — prevents low-review games with inflated scores
const MIN_LIST_REVIEWS = 20;      // for recent/thematic lists
const MIN_ALLTIME_REVIEWS = 50;   // for all-time lists (higher bar for classics)

// Confidence-weighted score SQL (inlined in ORDER BY):
// (score::float * GREATEST(review_count, 0) + 75.0 * 200.0) / (GREATEST(review_count, 0) + 200.0) DESC

// New collections use the existing, revalidated shared page. Keep them out
// of all other paths, including direct seeding, until separately enabled.
const extraCollections = hosted && !requested && !preview &&
  process.env.VERDICT_EDITORIAL_COLLECTIONS === 'year-end-v1' ? [
    {
      slug: 'critics-and-players-2026',
      title: '2026 releases with a second opinion',
      description: 'Full releases in 2026 with both a Verdict and a critic score of 80 or more, backed by at least 100 scoring reviews. Includes games leaving Early Access.',
      tags: ['editorial', '2026', 'critics'],
    },
    {
      slug: 'puzzle-adventures',
      title: 'Puzzle adventures worth getting lost in',
      description: 'Explore strange places and piece together their stories. Each pick pairs puzzle mechanics with adventure, exploration or narrative.',
      tags: ['editorial', 'puzzle', 'adventure'],
    },
  ] : [];

const ALL_BLUEPRINTS = [
  ...extraCollections,
  // ── 1. Best Recent Single-Player RPGs ──
  // FIX: Require explicit single-player tags, exclude multiplayer-focused games
  {
    slug: "best-single-player-rpgs",
    title: "Best Recent Single-Player RPGs",
    description: "Deep, solo RPG experiences from the last 4 years — rich worlds, complex systems, unforgettable stories.",
    tags: ["editorial", "rpg", "single-player"],
    query: async (_anticipation, sql, cohort) => sql`
      ${cohort}
      SELECT id FROM games
      WHERE genres && ARRAY['RPG']
        AND (tags && ARRAY['Singleplayer', 'Story Rich', 'Choices Matter', 'CRPG', 'JRPG', 'Action RPG']
             OR (tags && ARRAY['Open World'] AND NOT (tags && ARRAY['Multiplayer', 'Online Co-Op', 'Co-op Campaign', 'PvP', 'MMO', 'MMORPG'])))
        AND NOT (genres && ARRAY['Massively Multiplayer'])
        AND NOT (tags && ARRAY['Multiplayer', 'Online Co-Op', 'Co-op Campaign', 'PvP', 'MMO', 'MMORPG', 'Battle Royale'])
        AND release_date >= ${yearsAgoISO(4)}
        AND release_date <= CURRENT_DATE
        AND score >= 78
        AND review_count >= ${MIN_LIST_REVIEWS}
        AND cover_image IS NOT NULL AND cover_image != ''
        AND score > 0 AND verdict_label != 'COMING SOON'
      ORDER BY (score::float * GREATEST(review_count, 0) + 75.0 * 200.0) / (GREATEST(review_count, 0) + 200.0) DESC
      LIMIT 24
    `,
  },
  // ── 2. Best Co-op Games Right Now ──
  {
    slug: "best-co-op-games",
    title: "Best Co-op Games Right Now",
    description: "Games built for playing together — local or online co-op that reward teamwork.",
    tags: ["editorial", "co-op", "multiplayer"],
    query: async (_anticipation, sql, cohort) => sql`
      ${cohort}
      SELECT id FROM games
      WHERE tags && ARRAY['Co-op', 'Online Co-Op', 'Local Co-Op', 'Co-op Campaign']
        AND release_date >= ${yearsAgoISO(4)}
        AND release_date <= CURRENT_DATE
        AND score >= 74
        AND review_count >= ${MIN_LIST_REVIEWS}
        AND cover_image IS NOT NULL AND cover_image != ''
        AND score > 0 AND verdict_label != 'COMING SOON'
      ORDER BY (score::float * GREATEST(review_count, 0) + 75.0 * 200.0) / (GREATEST(review_count, 0) + 200.0) DESC,
             current_players DESC NULLS LAST
      LIMIT 24
    `,
  },
  // ── 3. Best Recent Horror Games ──
  // NOTE: 'Atmospheric' tag REMOVED — too broad, pulled non-horror games
  {
    slug: "best-horror-games",
    title: "Best Recent Horror Games",
    description: "Survival horror, psychological terror, and atmospheric dread — the best horror games since 2021.",
    tags: ["editorial", "horror", "genre"],
    query: async (_anticipation, sql, cohort) => sql`
      ${cohort}
      SELECT id FROM games
      WHERE (genres && ARRAY['Horror']
             OR tags && ARRAY['Horror', 'Survival Horror', 'Psychological Horror', 'Lovecraftian'])
        AND release_date >= ${yearsAgoISO(5)}
        AND release_date <= CURRENT_DATE
        AND score >= 72
        AND review_count >= ${MIN_LIST_REVIEWS}
        AND cover_image IS NOT NULL AND cover_image != ''
        AND score > 0 AND verdict_label != 'COMING SOON'
      ORDER BY (score::float * GREATEST(review_count, 0) + 75.0 * 200.0) / (GREATEST(review_count, 0) + 200.0) DESC
      LIMIT 24
    `,
  },
  // ── 4. Best Strategy & Builder Games ──
  {
    slug: "best-strategy-builder-games",
    title: "Best Strategy & Builder Games",
    description: "Grand strategy, 4X, city builders, and RTS games that demand your full attention.",
    tags: ["editorial", "strategy", "builder", "4x"],
    query: async (_anticipation, sql, cohort) => sql`
      ${cohort}
      SELECT id FROM games
      WHERE (genres && ARRAY['Strategy']
             OR tags && ARRAY['City Builder', 'Base Building', '4X', 'Grand Strategy', 'RTS', 'Turn-Based Strategy', 'Real Time Tactics'])
        AND NOT (genres && ARRAY['RPG'])
        AND release_date >= ${yearsAgoISO(5)}
        AND release_date <= CURRENT_DATE
        AND score >= 76
        AND review_count >= ${MIN_LIST_REVIEWS}
        AND cover_image IS NOT NULL AND cover_image != ''
        AND score > 0 AND verdict_label != 'COMING SOON'
      ORDER BY (score::float * GREATEST(review_count, 0) + 75.0 * 200.0) / (GREATEST(review_count, 0) + 200.0) DESC
      LIMIT 24
    `,
  },
  // ── 5. Best Story-Driven Adventures ──
  // FIX: Require explicit narrative tags, not just Adventure genre
  {
    slug: "best-story-driven-adventures",
    title: "Best Story-Driven Adventures",
    description: "Games where narrative is the star — cinematic storytelling, branching choices, emotional impact.",
    tags: ["editorial", "story", "narrative", "adventure"],
    query: async (_anticipation, sql, cohort) => sql`
      ${cohort}
      SELECT id FROM games
      WHERE tags && ARRAY['Story Rich', 'Choices Matter', 'Narrative', 'Cinematic', 'Visual Novel', 'Interactive Fiction', 'Emotional', 'Multiple Endings']
        AND NOT (genres && ARRAY['Strategy', 'Sports', 'Racing'])
        AND NOT (tags && ARRAY['Competitive', 'PvP', 'Battle Royale', 'Multiplayer'])
        AND release_date >= ${yearsAgoISO(4)}
        AND release_date <= CURRENT_DATE
        AND score >= 78
        AND review_count >= ${MIN_LIST_REVIEWS}
        AND cover_image IS NOT NULL AND cover_image != ''
        AND score > 0 AND verdict_label != 'COMING SOON'
      ORDER BY (score::float * GREATEST(review_count, 0) + 75.0 * 200.0) / (GREATEST(review_count, 0) + 200.0) DESC
      LIMIT 24
    `,
  },
  // ── 6. Best Indie Games Under 20 Hours ──
  {
    slug: "best-indie-under-20-hours",
    title: "Best Indie Games Under 20 Hours",
    description: "Tight, focused indie experiences you can finish in a weekend. No filler, all killer.",
    tags: ["editorial", "indie", "short", "accessible"],
    query: async (_anticipation, sql, cohort) => sql`
      ${cohort}
      SELECT id FROM games
      WHERE (genres && ARRAY['Indie'] OR tags && ARRAY['Indie'])
        AND hltb_main > 0
        AND hltb_main <= 20
        AND (tags && ARRAY['Singleplayer', 'Single Player', 'Single-player'])
        AND release_date <= CURRENT_DATE
        AND score >= 80
        AND review_count >= ${MIN_LIST_REVIEWS}
        AND cover_image IS NOT NULL AND cover_image != ''
        AND score > 0 AND verdict_label != 'COMING SOON'
      ORDER BY (score::float * GREATEST(review_count, 0) + 75.0 * 200.0) / (GREATEST(review_count, 0) + 200.0) DESC
      LIMIT 24
    `,
  },
  // ── 7. Best Competitive Multiplayer Games ──
  // FIX: Require explicit competitive tags, exclude casual/simulation
  {
    slug: "best-competitive-multiplayer",
    title: "Best Competitive Multiplayer Games",
    description: "Shooters, fighters, MOBAs, and sports games with active ranked scenes and deep skill ceilings.",
    tags: ["editorial", "competitive", "multiplayer", "pvp"],
    query: async (_anticipation, sql, cohort) => sql`
      ${cohort}
      SELECT id FROM games
      WHERE (tags && ARRAY['PvP', 'Competitive', 'eSports', 'Battle Royale', 'Arena Shooter', 'MOBA', 'Team-Based', 'Multiplayer']
             AND (genres && ARRAY['Shooter', 'Fighting', 'Sports'] OR tags && ARRAY['Fighting', 'FPS', 'Third-Person Shooter']))
        AND NOT (genres && ARRAY['RPG', 'Adventure', 'Simulation', 'Puzzle'])
        AND NOT (tags && ARRAY['Relaxing', 'Casual', 'Singleplayer', 'Story Rich'])
        AND release_date >= ${yearsAgoISO(5)}
        AND release_date <= CURRENT_DATE
        AND score >= 72
        AND review_count >= ${MIN_LIST_REVIEWS}
        AND cover_image IS NOT NULL AND cover_image != ''
        AND score > 0 AND verdict_label != 'COMING SOON'
      ORDER BY current_players DESC NULLS LAST,
             (score::float * GREATEST(review_count, 0) + 75.0 * 200.0) / (GREATEST(review_count, 0) + 200.0) DESC
      LIMIT 24
    `,
  },
  // ── 8. Most Wanted Upcoming Games ──
  // FIX: Must actually be UPCOMING (release_date > today), not just within the year
  ...[new Date().getUTCFullYear(), new Date().getUTCFullYear() + 1].map(annualYear => ({
    slug: `most-wanted-${annualYear}`,
    title: `Most Wanted Upcoming ${annualYear} Games`,
    description: `The most anticipated games releasing in ${annualYear}. Add them to your watchlist now.`,
    tags: ["editorial", "upcoming", String(annualYear), "wishlist"],
    query: async (anticipation, sql) => {
      const ids = [...anticipation.entries()]
        .filter(([, evidence]) => evidence.date.startsWith(String(annualYear) + "-"))
        .sort((a, b) => b[1].interest - a[1].interest)
        .slice(0, 60).map(([id]) => id);
      if (!ids.length) return [];
      const yearStr = String(annualYear);
      const today = new Date().toISOString().slice(0, 10);
      return sql`
        SELECT id FROM games
        WHERE rawg_id = ANY(${ids}::integer[])
          AND (release_date IS NULL OR (release_date > ${today} AND release_date >= ${yearStr + "-01-01"} AND release_date < ${String(annualYear + 1) + "-01-01"}))
          AND cover_image IS NOT NULL AND cover_image != ''
        ORDER BY array_position(${ids}::integer[], rawg_id), release_date, id
        LIMIT 60
      `;
    },
  })),
  // ── 9. Best Deckbuilders & Turn-Based Games ──
  // NOTE: 'Roguelike'/'Roguelite' tags REMOVED — too broad, pulled action games like Sifu
  {
    slug: "best-deckbuilders-turn-based",
    title: "Best Deckbuilders & Turn-Based Games",
    description: "Roguelike deckbuilders, tactical turn-based RPGs, and deep card-game hybrids.",
    tags: ["editorial", "deckbuilder", "turn-based"],
    query: async (_anticipation, sql, cohort) => sql`
      ${cohort}
      SELECT id FROM games
      WHERE (tags && ARRAY['Deckbuilder', 'Card Game', 'Turn-Based', 'Turn-Based Combat', 'Turn-Based Tactics', 'Roguelike Deckbuilder']
             OR genres && ARRAY['Card Game'])
        AND release_date >= ${yearsAgoISO(5)}
        AND release_date <= CURRENT_DATE
        AND score >= 76
        AND review_count >= ${MIN_LIST_REVIEWS}
        AND cover_image IS NOT NULL AND cover_image != ''
        AND score > 0 AND verdict_label != 'COMING SOON'
      ORDER BY (score::float * GREATEST(review_count, 0) + 75.0 * 200.0) / (GREATEST(review_count, 0) + 200.0) DESC
      LIMIT 24
    `,
  },
  // ── 10. Hidden Gems Since 2024 ──
  {
    slug: "hidden-gems-since-2024",
    title: "Hidden Gems Since 2024",
    description: "Critically acclaimed games since 2024 that didn't get the spotlight they deserved. High scores, low hype.",
    tags: ["editorial", "hidden-gems", "underrated", "2024"],
    query: async (_anticipation, sql, cohort) => sql`
      ${cohort}
      SELECT id FROM games
      WHERE score >= 82
        AND review_count >= ${MIN_LIST_REVIEWS}
        AND review_count < 1000
        AND release_date >= '2024-01-01'
        AND release_date <= CURRENT_DATE
        AND cover_image IS NOT NULL AND cover_image != ''
        AND score > 0 AND verdict_label != 'COMING SOON'
      ORDER BY (score::float * GREATEST(review_count, 0) + 75.0 * 200.0) / (GREATEST(review_count, 0) + 200.0) DESC,
             review_count ASC
      LIMIT 24
    `,
  },

  // ═══════════════════════════════════════════════════════
  // All-time & thematic lists (lists 11–22)
  // ═══════════════════════════════════════════════════════

  // ── 11. Sci-Fi Epics ──
  {
    slug: "sci-fi-epics",
    title: "Sci-Fi Epics",
    description: "Sprawling science fiction adventures across space, time, and cyberpunk cityscapes.",
    tags: ["editorial", "sci-fi", "space", "cyberpunk"],
    query: async (_anticipation, sql, cohort) => sql`
      ${cohort}
      SELECT id FROM games
      WHERE tags && ARRAY['Sci-fi', 'Space', 'Cyberpunk', 'Futuristic']
        AND release_date <= CURRENT_DATE
        AND score >= 78
        AND review_count >= ${MIN_ALLTIME_REVIEWS}
        AND cover_image IS NOT NULL AND cover_image != ''
        AND score > 0 AND verdict_label != 'COMING SOON'
      ORDER BY (score::float * GREATEST(review_count, 0) + 75.0 * 200.0) / (GREATEST(review_count, 0) + 200.0) DESC
      LIMIT 24
    `,
  },
  // ── 12. Best Platformers ──
  // FIX: Require explicit platformer genre/tags, exclude non-platforming games
  {
    slug: "best-platformers",
    title: "Best Platformers",
    description: "Precision jumps, creative level design, and tight controls — 2D and 3D platforming at its finest.",
    tags: ["editorial", "platformer", "2d", "3d"],
    query: async (_anticipation, sql, cohort) => sql`
      ${cohort}
      SELECT id FROM games
      WHERE (genres && ARRAY['Platformer']
             OR tags && ARRAY['Platformer', '2D Platformer', '3D Platformer', 'Precision Platformer', 'Collectathon'])
        AND NOT (genres && ARRAY['Sports', 'Racing', 'Strategy', 'Simulation'])
        AND NOT (tags && ARRAY['Multiplayer', 'PvP', 'MMO', 'MMORPG'])
        AND release_date <= CURRENT_DATE
        AND score >= 78
        AND review_count >= ${MIN_ALLTIME_REVIEWS}
        AND cover_image IS NOT NULL AND cover_image != ''
        AND score > 0 AND verdict_label != 'COMING SOON'
      ORDER BY (score::float * GREATEST(review_count, 0) + 75.0 * 200.0) / (GREATEST(review_count, 0) + 200.0) DESC
      LIMIT 24
    `,
  },
  // ── 13. Best Roguelikes & Roguelites ──
  {
    slug: "best-roguelikes-roguelites",
    title: "Best Roguelikes & Roguelites",
    description: "Procedural runs, permadeath tension, and the 'just one more run' loop perfected.",
    tags: ["editorial", "roguelike", "roguelite", "procedural"],
    query: async (_anticipation, sql, cohort) => sql`
      ${cohort}
      SELECT id FROM games
      WHERE tags && ARRAY['Roguelike', 'Roguelite', 'Roguevania', 'Roguelike Deckbuilder']
        AND release_date <= CURRENT_DATE
        AND score >= 78
        AND review_count >= ${MIN_ALLTIME_REVIEWS}
        AND cover_image IS NOT NULL AND cover_image != ''
        AND score > 0 AND verdict_label != 'COMING SOON'
      ORDER BY (score::float * GREATEST(review_count, 0) + 75.0 * 200.0) / (GREATEST(review_count, 0) + 200.0) DESC
      LIMIT 24
    `,
  },
  // ── 14. Critically Acclaimed in 2024 ──
  {
    slug: "critically-acclaimed-2024",
    title: "Critically Acclaimed in 2024",
    description: "The highest-rated games released in 2024, backed by strong review consensus.",
    tags: ["editorial", "2024", "critically-acclaimed", "best-of"],
    query: async (_anticipation, sql, cohort) => sql`
      ${cohort}
      SELECT id FROM games
      WHERE release_date >= '2024-01-01'
        AND release_date <= '2024-12-31'
        AND score >= 80
        AND review_count >= ${MIN_ALLTIME_REVIEWS}
        AND cover_image IS NOT NULL AND cover_image != ''
        AND score > 0 AND verdict_label != 'COMING SOON'
      ORDER BY (score::float * GREATEST(review_count, 0) + 75.0 * 200.0) / (GREATEST(review_count, 0) + 200.0) DESC
      LIMIT 24
    `,
  },
  // ── 15. Best Multiplayer Experiences ──
  {
    slug: "best-multiplayer-experiences",
    title: "Best Multiplayer Experiences",
    description: "The best games to play with friends or strangers — from co-op adventures to party games.",
    tags: ["editorial", "multiplayer", "social", "party"],
    query: async (_anticipation, sql, cohort) => sql`
      ${cohort}
      SELECT id FROM games
      WHERE (tags && ARRAY['Multiplayer', 'Online Co-Op', 'Local Multiplayer', 'Local Co-Op', 'Party Game']
             OR genres && ARRAY['Massively Multiplayer'])
        AND release_date <= CURRENT_DATE
        AND score >= 76
        AND review_count >= ${MIN_ALLTIME_REVIEWS}
        AND cover_image IS NOT NULL AND cover_image != ''
        AND score > 0 AND verdict_label != 'COMING SOON'
      ORDER BY (score::float * GREATEST(review_count, 0) + 75.0 * 200.0) / (GREATEST(review_count, 0) + 200.0) DESC,
             current_players DESC NULLS LAST
      LIMIT 24
    `,
  },
  // ── 16. Survival Horror Essentials ──
  // FIX: Require explicit survival horror tags, not just generic Horror genre
  {
    slug: "survival-horror-essentials",
    title: "Survival Horror Essentials",
    description: "Resource management meets terror — the best survival horror games of all time.",
    tags: ["editorial", "survival-horror", "horror", "classic"],
    query: async (_anticipation, sql, cohort) => sql`
      ${cohort}
      SELECT id FROM games
      WHERE tags && ARRAY['Survival Horror', 'Psychological Horror', 'Horror']
        AND (tags && ARRAY['Survival', 'Resource Management', 'Atmospheric', 'Dark'] 
             OR genres && ARRAY['Horror'])
        AND NOT (genres && ARRAY['Strategy', 'Sports', 'Racing', 'Puzzle'])
        AND NOT (tags && ARRAY['Comedy', 'Funny', 'Cute', 'Relaxing'])
        AND release_date <= CURRENT_DATE
        AND score >= 76
        AND review_count >= ${MIN_ALLTIME_REVIEWS}
        AND cover_image IS NOT NULL AND cover_image != ''
        AND score > 0 AND verdict_label != 'COMING SOON'
      ORDER BY (score::float * GREATEST(review_count, 0) + 75.0 * 200.0) / (GREATEST(review_count, 0) + 200.0) DESC
      LIMIT 24
    `,
  },
  // ── 17. Best Strategy Games (all-time) ──
  {
    slug: "best-strategy-games",
    title: "Best Strategy Games",
    description: "All-time greats in tactics, grand strategy, 4X, and real-time strategy.",
    tags: ["editorial", "strategy", "tactics", "all-time"],
    query: async (_anticipation, sql, cohort) => sql`
      ${cohort}
      SELECT id FROM games
      WHERE genres && ARRAY['Strategy']
        AND release_date <= CURRENT_DATE
        AND score >= 78
        AND review_count >= ${MIN_ALLTIME_REVIEWS}
        AND cover_image IS NOT NULL AND cover_image != ''
        AND score > 0 AND verdict_label != 'COMING SOON'
      ORDER BY (score::float * GREATEST(review_count, 0) + 75.0 * 200.0) / (GREATEST(review_count, 0) + 200.0) DESC
      LIMIT 24
    `,
  },
  // ── 18. Top Open World Adventures ──
  {
    slug: "top-open-world-adventures",
    title: "Top Open World Adventures",
    description: "Vast, explorable worlds packed with discovery, quests, and emergent storytelling.",
    tags: ["editorial", "open-world", "exploration", "adventure"],
    query: async (_anticipation, sql, cohort) => sql`
      ${cohort}
      SELECT id FROM games
      WHERE tags && ARRAY['Open World']
        AND (genres && ARRAY['Adventure', 'Action', 'RPG']
             OR tags && ARRAY['Exploration', 'Story Rich', 'Action RPG', 'Action-Adventure'])
        AND NOT (genres && ARRAY['Sports', 'Racing', 'Simulation', 'Strategy'])
        AND NOT (tags && ARRAY['City Builder', 'Base Building', 'Colony Sim', 'Management', 'Competitive', 'PvP', 'MMO', 'MMORPG'])
        AND release_date <= CURRENT_DATE
        AND score >= 78
        AND review_count >= ${MIN_ALLTIME_REVIEWS}
        AND cover_image IS NOT NULL AND cover_image != ''
        AND score > 0 AND verdict_label != 'COMING SOON'
      ORDER BY (score::float * GREATEST(review_count, 0) + 75.0 * 200.0) / (GREATEST(review_count, 0) + 200.0) DESC
      LIMIT 24
    `,
  },
  // ── 19. Essential Metroidvanias ──
  {
    slug: "essential-metroidvanias",
    title: "Essential Metroidvanias",
    description: "Interconnected maps, ability-gated exploration, and satisfying progression loops.",
    tags: ["editorial", "metroidvania", "exploration", "2d"],
    query: async (_anticipation, sql, cohort) => sql`
      ${cohort}
      SELECT id FROM games
      WHERE tags && ARRAY['Metroidvania']
        AND release_date <= CURRENT_DATE
        AND score >= 78
        AND review_count >= ${MIN_ALLTIME_REVIEWS}
        AND cover_image IS NOT NULL AND cover_image != ''
        AND score > 0 AND verdict_label != 'COMING SOON'
      ORDER BY (score::float * GREATEST(review_count, 0) + 75.0 * 200.0) / (GREATEST(review_count, 0) + 200.0) DESC
      LIMIT 24
    `,
  },
  // ── 20. Hidden Indie Gems ──
  {
    slug: "hidden-indie-gems",
    title: "Hidden Indie Gems",
    description: "Under-the-radar indie games with outstanding quality — small studios, big impact.",
    tags: ["editorial", "indie", "hidden-gems", "underrated"],
    query: async (_anticipation, sql, cohort) => sql`
      ${cohort}
      SELECT id FROM games
      WHERE (genres && ARRAY['Indie'] OR tags && ARRAY['Indie'])
        AND score >= 84
        AND review_count >= ${MIN_LIST_REVIEWS}
        AND review_count < 500
        AND release_date <= CURRENT_DATE
        AND cover_image IS NOT NULL AND cover_image != ''
        AND score > 0 AND verdict_label != 'COMING SOON'
      ORDER BY (score::float * GREATEST(review_count, 0) + 75.0 * 200.0) / (GREATEST(review_count, 0) + 200.0) DESC
      LIMIT 24
    `,
  },
  // ── 21. Cozy Games to Unwind With ──
  {
    slug: "cozy-games-to-unwind",
    title: "Cozy Games to Unwind With",
    description: "Gentle, relaxing experiences perfect for unwinding — farming, crafting, and wholesome adventures.",
    tags: ["editorial", "cozy", "relaxing", "casual"],
    query: async (_anticipation, sql, cohort) => sql`
      ${cohort}
      SELECT id FROM games
      WHERE tags && ARRAY['Relaxing', 'Casual', 'Wholesome', 'Cozy', 'Farming Sim', 'Life Sim']
        AND release_date <= CURRENT_DATE
        AND score >= 76
        AND review_count >= ${MIN_LIST_REVIEWS}
        AND cover_image IS NOT NULL AND cover_image != ''
        AND score > 0 AND verdict_label != 'COMING SOON'
      ORDER BY (score::float * GREATEST(review_count, 0) + 75.0 * 200.0) / (GREATEST(review_count, 0) + 200.0) DESC
      LIMIT 24
    `,
  },
  // ── 22. Best Action RPGs of All Time ──
  {
    slug: "best-action-rpgs",
    title: "Best Action RPGs of All Time",
    description: "Real-time combat meets deep progression — the finest action RPGs ever made.",
    tags: ["editorial", "action-rpg", "rpg", "action"],
    query: async (_anticipation, sql, cohort) => sql`
      ${cohort}
      SELECT id FROM games
      WHERE genres && ARRAY['RPG']
        AND (tags && ARRAY['Action RPG', 'Souls-like', 'Hack and Slash']
             OR (genres && ARRAY['Action'] AND tags && ARRAY['Action RPG']))
        AND (NOT (tags && ARRAY['Action-Adventure']) OR tags && ARRAY['Action RPG'])
        AND release_date <= CURRENT_DATE
        AND score >= 80
        AND review_count >= ${MIN_ALLTIME_REVIEWS}
        AND cover_image IS NOT NULL AND cover_image != ''
        AND score > 0 AND verdict_label != 'COMING SOON'
      ORDER BY (score::float * GREATEST(review_count, 0) + 75.0 * 200.0) / (GREATEST(review_count, 0) + 200.0) DESC
      LIMIT 24
    `,
  },
];
// Merged collections keep their saved rows but are no longer refilled.
const LIST_BLUEPRINTS = ALL_BLUEPRINTS.filter(({ slug }) => !Object.hasOwn(RETIRED_COLLECTIONS, slug));

const CANONICAL_COUNTER_STRIKE_APPS = new Set([10, 80, 240, 730, 4465480]);
const LEGACY_CANONICAL_APPS = new Set([4465480]);

function normalizeCanonicalText(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function getCanonicalKey(row) {
  if (row.steam_app_id != null && CANONICAL_COUNTER_STRIKE_APPS.has(row.steam_app_id)) {
    return "special:counter-strike";
  }

  if (row.steam_app_id != null) {
    return `steam:${row.steam_app_id}`;
  }

  return `title:${normalizeCanonicalText(row.title)}`;
}

function pickPreferredCanonicalRow(a, b) {
  const score = (row) => {
    let value = 0;

    if (!LEGACY_CANONICAL_APPS.has(row.steam_app_id)) {
      value += 1000;
    }

    if (row.steam_app_id === 730) {
      value += 4000;
    }

    if (row.steam_app_id === 4465480) {
      value -= 1000;
    }

    value += Math.min((row.current_players ?? 0) / 1000, 500);
    value += (row.verdict_score ?? row.score ?? 0) * 2;
    value += Math.min((row.review_count ?? 0) / 1000, 200);
    value += (row.confidence ?? 0) * 150;

    if (row.release_date) {
      const ageDays = Math.max(0, (Date.now() - new Date(row.release_date).getTime()) / 86400000);
      value += Math.max(0, 60 - Math.min(ageDays / 30, 60));
    }

    return value;
  };

  return score(b) > score(a) ? b : a;
}

async function readCanonicalGames(sql, ids, slug, anticipation) {
  if (ids.length === 0) {
    return [];
  }

  const rows = await sql`
    SELECT ${sql(EDITORIAL_GAME_COLUMNS.split(","))}, current_players, verdict_score, igdb_id, header_image
    FROM public.games
    WHERE id = ANY(${ids}::uuid[])
  `;
  const annual = /^most-wanted-\d{4}$/.test(slug);
  if (annual && rows.length) {
    const sources = await sql`SELECT game_id, jsonb_build_object('id', raw_data->'id', 'release_dates', raw_data->'release_dates') AS evidence
      FROM game_sources WHERE game_id = ANY(${rows.map(row => row.id)}::uuid[]) AND source_name = 'igdb' AND raw_data ? 'release_dates'`;
    const byId = new Map(sources.map(row => [row.game_id, row.evidence]));
    for (const row of rows) row.releaseTiming = annualReleaseTiming(row, byId.get(row.id), anticipation.get(row.rawg_id)?.date);
  }
  const eligible = rows.filter(row => !editorialExclusion(slug, row)
    && (!annual || matchesEditorialAnticipation(row, anticipation)));
  const rowsById = new Map(eligible.map(row => [row.id, row]));
  const byGroup = new Map();

  for (const id of ids) {
    const row = rowsById.get(id);
    if (!row) continue;
    const key = getCanonicalKey(row);
    const existing = byGroup.get(key);
    byGroup.set(key, existing ? pickPreferredCanonicalRow(existing, row) : row);
  }

  return Array.from(byGroup.values()).sort((a, b) => compareEditorialGames(slug, a, b, anticipation));
}

// ── Main ──

console.log("═══════════════════════════════════════════");
console.log("  VERDICT.GAMES — Seed Curated Lists");
console.log(`  ${new Date().toISOString()}`);
console.log("═══════════════════════════════════════════\n");

const locked = preview || await acquireLock(sql, 'seed-curated-lists');
if (!locked) { await closeDb(sql, 'seed-curated-lists'); process.exit(0); }

const startedAt = Date.now();

let created = 0;
let updated = 0;
let skipped = 0;
let phase = 'select managed list';
let candidateCursor;
let run;
let runMetadata;

try {
const slotTime = new Date(slot);
const regular = LIST_BLUEPRINTS.filter(blueprint => !blueprint.slug.startsWith("most-wanted-"));
const epochDay = Math.floor(slotTime.valueOf() / 86_400_000);
const regularRotation = hosted && !requested && slotTime.getUTCHours() !== 20;
const nextRegularSlug = regularRotation ? await nextRegularCuratedList(read, regular.map(blueprint => blueprint.slug)) : null;
const selectedBlueprints = requested ? LIST_BLUEPRINTS.filter(blueprint => blueprint.slug === requested)
  : hosted ? [slotTime.getUTCHours() === 20
  ? LIST_BLUEPRINTS.find(blueprint => blueprint.slug === "most-wanted-" +
    (slotTime.getUTCFullYear() + (slotTime.getUTCMonth() === 11 || epochDay % 2 === 0 ? 1 : 0)))
  : regular.find(blueprint => blueprint.slug === nextRegularSlug)] : LIST_BLUEPRINTS;
if (hosted && (selectedBlueprints.length !== 1 || !selectedBlueprints[0])) throw new Error("Expected one known managed-list blueprint");

runMetadata = hosted ? { list: selectedBlueprints[0].slug, ...(regularRotation && { regularRotation: true }) } : {};
if (!preview) run = await startRun(sql, 'seed-curated-lists', runMetadata, { strict: hosted });

phase = 'refresh shared editorial candidates';
const shared = regularRotation && !preview
  ? await refreshSharedCuratedCandidates(read, writeCurationCheckpoint, regular.map(blueprint => blueprint.slug))
  : null;
if (shared) runMetadata.sharedCandidateCursor = shared.cursor;

phase = 'read editorial snapshot';
const requiresUpcoming = !entries && selectedBlueprints.some(blueprint => blueprint.slug.startsWith('most-wanted-'));
const [snapshot] = requiresUpcoming ? await read(tx => tx`SELECT payload, fetched_at FROM gx_cache WHERE feed_key = ${EDITORIAL_UPCOMING_SNAPSHOT_KEY} LIMIT 1`) : [];
const snapshotAge = snapshot ? Date.now() - new Date(snapshot.fetched_at).getTime() : Infinity;
const anticipation = editorialAnticipation(snapshotAge >= 0 && snapshotAge <= 12 * 60 * 60 * 1000 ? snapshot.payload : null);
// Enter the score index at the selected band instead of visiting and
// discarding up to 288 heap tuples before the candidate limit.
const candidateDay = Number.isFinite(epochDay) ? epochDay : Math.floor(Date.now() / 86_400_000);
const scoreCeiling = [100, 94, 89, 84][candidateDay % 4];
for (const blueprint of selectedBlueprints) {
  console.log(`\n📋 Processing: "${blueprint.title}"`);

  if (entries) {
    phase = 'qualify reviewed placements';
    const targets = entries.split(",").map(entry => {
      const [slug, igdb] = entry.split(":");
      return [slug, Number(igdb)];
    });
    const reviewed = new Map(targets);
    if (reviewed.size !== targets.length) throw new Error("Duplicate reviewed placement");
    const rows = await read(tx => tx`SELECT id,slug FROM public.games WHERE slug = ANY(${[...reviewed.keys()]}::text[])`, true);
    if (rows.length !== reviewed.size) throw new Error("Reviewed identities are outside the current public catalogue");
    const matches = new Map(rows.map(row => [row.slug, row.id]));
    const change = await publishManagedList(sql, blueprint, {
      constrainedIds: [...reviewed.keys()].map(slug => matches.get(slug)), preview, hosted, reviewed,
    });
    console.log(JSON.stringify({ slug: blueprint.slug, change, reviewed: reviewed.size, additive: true }));
    if (change === "updated") updated++;
    else skipped++;
    continue;
  }

  // Run query to get game IDs
  phase = 'read editorial candidate window';
  const window = !shared && hosted && !requested && !blueprint.slug.startsWith('most-wanted-')
    ? await readCuratedCandidateWindow(read, blueprint.slug) : null;
  if (window) candidateCursor = window.nextCursor;
  phase = 'select editorial candidate IDs';
  const gameRows = shared ? await reviewedCandidates(read, blueprint.slug, shared.shortlists[blueprint.slug]) : await read(tx => {
    const cohort = window ? tx`WITH games AS MATERIALIZED (
      SELECT id, genres, tags, release_date, score, review_count, cover_image, verdict_label, hltb_main, current_players
      FROM public.games WHERE id = ANY(${window.ids}::uuid[]) AND score >= 70
    )` : hosted ? tx`WITH games AS MATERIALIZED (
      SELECT id, genres, tags, release_date, score, review_count, cover_image, verdict_label, hltb_main, current_players
      FROM public.games WHERE score >= 70 AND score <= ${scoreCeiling} ORDER BY score DESC LIMIT 96
    )` : tx``;
    return blueprint.query(anticipation, tx, cohort);
  }, true).catch((e) => {
    if (hosted || isInfrastructureDbError(e)) throw e;
    console.log(`  ✗ Query failed: ${e.message}`);
    return [];
  });

  if (gameRows.length === 0) {
    console.log("  ⚠ No games found, skipping");
    skipped++;
    continue;
  }

  phase = 'read current managed placements';
  const saved = hosted ? await read(tx => tx`SELECT item.game_id FROM public.list_items item
    JOIN public.lists list ON list.id=item.list_id WHERE list.slug=${blueprint.slug} AND list.owner_id IS NULL
      AND list.is_public AND list.is_system_managed ORDER BY item.position,item.id LIMIT 16`, true) : [];
  const savedIds = saved.map(row => row.game_id);
  const candidateIds = [...new Set([...savedIds, ...gameRows.map(row => row.id)])];
  if (extraCollections.includes(blueprint) && candidateIds.length > 40) {
    // The approved twelve plus 24 shortlisted games always fit. Additional
    // saved identities cannot be the approved edition and must be preserved.
    skipped++;
    continue;
  }
  phase = 'qualify and hydrate editorial games';
  const qualified = await read(tx => readCanonicalGames(tx, candidateIds, blueprint.slug, anticipation), extraCollections.includes(blueprint));
  const qualifiedById = new Map(qualified.map(game => [game.id, game]));
  const allIds = [...qualifiedById.keys()];
  const retained = savedIds.filter(id => allIds.includes(id));
  phase = 'read managed placement evidence';
  const selection = shared ? chooseRegularCuratedPlacements(retained, allIds,
    await readAutomaticCuratedPlacements(read, blueprint.slug),
    await readCuratedAppearanceCounts(read, allIds, Object.keys(shared.shortlists), blueprint.slug)) : null;
  const rankedIds = selection?.ids ?? selectEditorialIds([...retained, ...allIds], gameAppearanceCount, Math.max(12, retained.length));
  const constrainedIds = extraCollections.includes(blueprint)
    ? reviewedOrder(blueprint.slug, rankedIds, qualifiedById) : rankedIds;
  if ((extraCollections.includes(blueprint) || /^most-wanted-\d{4}$/.test(blueprint.slug)) && constrainedIds.length < ANNUAL_LIST_TARGET) {
    console.log('  Evidence does not support a complete edition; preserving existing placements');
    skipped++;
    continue;
  }
  if (!constrainedIds.length) {
    console.log('  No records passed the editorial contract; preserving the saved selection');
    skipped++;
    continue;
  }

  // Get a unique cover image for this list (avoid duplicates across lists)
  const selected = constrainedIds.map(id => qualifiedById.get(id));
  if (extraCollections.includes(blueprint) && !matchesReviewedEdition(blueprint.slug, selected, savedIds)) {
    console.log('  Waiting for the complete reviewed edition. Preserving existing placements.');
    skipped++;
    continue;
  }
  const images = selected.map(game => game.header_image || game.cover_image).filter(Boolean);
  const coverImage = images.find(image => !usedCoverImages.has(image)) || images[0] || "";
  if (coverImage) usedCoverImages.add(coverImage);

  const previewText = blueprint.description;
  const bodyText = blueprint.description;
  const seedHash = buildSeedHash({
    slug: blueprint.slug,
    title: blueprint.title,
    previewText,
    bodyText,
    tags: blueprint.tags,
  }, constrainedIds);

  phase = 'persist guarded managed placements';
  const change = await publishManagedList(sql, blueprint, { previewText, bodyText, coverImage, seedHash, constrainedIds,
    preview, hosted, expectedItemIds: shared ? savedIds : undefined });
  if (selection && ['created', 'updated', 'unchanged'].includes(change)) {
    runMetadata.automaticPlacementIds = selection.automaticPlacementIds;
  }
  if (preview) {
    console.log(JSON.stringify({ slug: blueprint.slug, change, qualified: allIds.length,
      proposed: selected.map(({ slug, title, release_date, hltb_main }) => ({ slug, title, release_date, hltb_main })) }));
  }
  if (change === "created") created++;
  else if (change === "updated") updated++;
  else skipped++;
  if (change === "preserved") {
    console.log("  Preserved protected or manually edited list");
    continue;
  }

  // Record these games as used (global + pairwise overlap tracking)
  for (const id of constrainedIds) gameAppearanceCount.set(id, (gameAppearanceCount.get(id) ?? 0) + 1);

  console.log(`  ✓ ${change}: ${constrainedIds.length} qualified games`);
}

// Stale blueprints are retained. Publication never removes lists.

console.log("\n═══════════════════════════════════════════");
console.log(`  Created: ${created} | Updated: ${updated} | Skipped: ${skipped}`);
console.log("  ✅ Done!");
console.log("═══════════════════════════════════════════\n");

if (run) await finishRun(sql, run.id, {
  rows_created: created,
  rows_updated: updated,
  rows_skipped: skipped,
  rows_scanned: selectedBlueprints.length,
  strict: hosted,
  metadata: { ...runMetadata, ...(candidateCursor && { candidateCursor }),
    elapsed: ((Date.now() - startedAt) / 1000).toFixed(1) },
});
} catch (err) {
  console.error('Curated-list maintenance failed in %s (%s)', phase, err.code ?? err.name);
  try {
    if (run) await finishRun(sql, run.id, { error_message: err.message, metadata: runMetadata });
  } catch (logError) {
    console.error(`❌ Could not record curated-list failure: ${logError.message}`);
  }
  if (!preview) await releaseLock(sql, 'seed-curated-lists');
  await closeDb(sql, 'seed-curated-lists');
  process.exit(1);
}

if (!preview) await releaseLock(sql, 'seed-curated-lists');
await closeDb(sql, 'seed-curated-lists');
