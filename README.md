<div align="center">
  <img src="public/icon-192.png" width="76" height="76" alt="Verdict Games mark">
  <h1>Verdict Games</h1>
  <p>Find your next game, compare editions and ratings, and keep track of what you play.</p>
  <p>
    <a href="https://www.verdict.games/">Open Verdict Games</a> ·
    <a href="DOCUMENTATION.md">Technical reference</a> ·
    <a href="docs/performance/evidence.md">Engineering evidence</a>
  </p>
  <p>
    <a href="https://github.com/Yogesh-VG0/VerdictGames/actions/workflows/quality-checks.yml"><img alt="Quality and dependency checks on main" src="https://github.com/Yogesh-VG0/VerdictGames/actions/workflows/quality-checks.yml/badge.svg?branch=main"></a>
    <a href="https://github.com/Yogesh-VG0/VerdictGames/actions/workflows/security-regression.yml"><img alt="Security and browser regression workflow" src="https://github.com/Yogesh-VG0/VerdictGames/actions/workflows/security-regression.yml/badge.svg?event=pull_request"></a>
  </p>
</div>

<p align="center">
  <a href="https://www.verdict.games/"><img src="docs/assets/screenshots/homepage-dark.webp" width="1120" alt="Verdict Games dark homepage with its featured game, catalogue navigation, and release discovery"></a>
</p>

## Explore the catalogue

- **Discover games.** Search by title or studio, filter and rank the catalogue in Explore, or follow upcoming launches on the release calendar.
- **Make a pick.** Compare games, browse developer and publisher catalogues, and see related titles, score evidence, Steam activity, and store information where available.
- **Keep a collection.** Save games in your library, track status and play time, and share reviews or public lists. Private library data and account settings stay behind authentication.
- **Follow the release cycle.** Find trending, top-rated, anticipated and recently released games, plus curated lists, gaming news and deals.

<details>
<summary>See Explore in light mode</summary>

[![Verdict Games Explore in light mode with catalogue filters, sorting and game cards](docs/assets/screenshots/explore-light.webp)](https://www.verdict.games/explore)

</details>

<details>
<summary>See a tracked game and its rating evidence</summary>

[![Hades detail with game artwork, Verdict score and provider evidence](docs/assets/screenshots/hades-detail-dark.webp)](https://www.verdict.games/game/hades)

</details>

## How Verdict scores work

A Wilson lower bound discounts small community review samples. The app blends that estimate with available critic scores using evidence-sensitive weights. Low confidence limits the verdict label, and upcoming or insufficiently rated games have distinct display states. [Scoring formulas and worked examples](docs/reference/scoring.md)

## Engineering highlights

- A matched **cold Recently Added fixture went from six database reads to two**, a 66.7% reduction for that test. Ranked candidate IDs are shared across pages and filters are reapplied during hydration. [Evidence](docs/performance/evidence.md#incumbent-application)
- The public sitemap returned **11,599 unique canonical URLs** in a production sample on 30 November 2026. The same run verified the apex redirect and anonymous session denial. [Evidence](docs/performance/evidence.md#production-observations)
- An **archive-based Cloudflare rehearsal** emitted 8,342 game pages and 3,201 developer hubs. Compact output cut the file count from 69,459 to 11,744. The public site continues to run on Vercel. [Evidence](docs/performance/evidence.md#cloudflare-and-portable-catalogue)

<p>
  <img src="https://img.shields.io/badge/Next.js-App%20Router-111827?logo=nextdotjs&amp;logoColor=white" alt="Next.js App Router">
  <img src="https://img.shields.io/badge/React-UI-155B70?logo=react&amp;logoColor=white" alt="React UI">
  <img src="https://img.shields.io/badge/TypeScript-application-205A93?logo=typescript&amp;logoColor=white" alt="TypeScript application">
  <img src="https://img.shields.io/badge/Supabase-Auth%20%2B%20Postgres-176B52?logo=supabase&amp;logoColor=white" alt="Supabase Auth and Postgres">
  <img src="https://img.shields.io/badge/PostgreSQL-data-2D5373?logo=postgresql&amp;logoColor=white" alt="PostgreSQL database">
  <img src="https://img.shields.io/badge/Vercel-production-27272A?logo=vercel&amp;logoColor=white" alt="Vercel production hosting">
  <img src="https://img.shields.io/badge/Cloudflare-public%20catalogue-9A4311?logo=cloudflare&amp;logoColor=white" alt="Cloudflare public catalogue">
</p>

| Layer | Technologies |
| --- | --- |
| Application and UI | Next.js, React, TypeScript, Tailwind CSS, Framer Motion, Lucide and TanStack Query |
| Data, identity and media | Supabase Auth and Storage, PostgreSQL, Postgres.js, verified provider adapters and optional Cloudinary |
| Hosting and automation | Vercel, Cloudflare Workers and Static Assets, D1, Durable Objects and GitHub Actions |
| Quality and security | Vitest, Playwright, TypeScript, ESLint, npm audit and disposable Supabase tooling |

## Architecture

```mermaid
flowchart TD
    Browser["Browser"] --> App["Next.js on Vercel"]
    App --> DB["Supabase Auth and PostgreSQL"]
    App --> Providers["IGDB, RAWG, Steam and GX"]
    App --> Edge["Cloudflare Workers, Static Assets and D1"]
    Cron["Cloudflare Cron"] --> Actions["GitHub Actions"]
    Actions --> DB
    Actions --> Providers
    Actions --> Edge
```

Vercel serves the application. Cloudflare serves certified catalogue documents and supports bounded indexed reads. Supabase retains editorial authority, account data and private transactions. Hosted maintenance uses Cloudflare Cron and GitHub Actions. [Architecture and publication flow](docs/architecture/flows.md)

## Run locally

Use **Node.js 24** and **npm 9+**.

```sh
git clone https://github.com/Yogesh-VG0/VerdictGames.git
cd VerdictGames
npm ci --ignore-scripts
npm run dev
```

Open [localhost:3000](http://localhost:3000). The app can start without credentials. For populated catalogue pages and account flows, configure an isolated Supabase instance and copy [the environment template](.env.example) to `.env.local`. [Local setup and checks](docs/development/local.md)

| Path | What you’ll find |
| --- | --- |
| [`src/app/`](src/app) | Pages, metadata and API routes |
| [`src/lib/`](src/lib) | Catalogue queries, ranking, caching, providers and Auth |
| [`supabase/`](supabase) | Local configuration, migrations and policies |
| [`scripts/`](scripts) | Ingestion, maintenance and verification |
| [`ops/`](ops) | Staged public catalogue and scheduler tooling |
| [`.github/workflows/`](.github/workflows) | Quality, security and native maintenance workflows |

## Project status

Cloudflare serves eligible anonymous game and developer pages and the catalogue sitemap. Vercel uses D1 projections for Search, Browse and Compare. Supabase retains accounts, private transactions and live Steam collection. Cloudflare Cron and GitHub Actions run catalogue maintenance. The project targets **$0/month in infrastructure service charges**. [Deployment status](DOCUMENTATION.md#production-status) · [Production operations](docs/operations/production.md)

## Documentation

- [Backend setup and deployment](BACKEND_SETUP.md)
- [API, database, UI and operations references](DOCUMENTATION.md#complete-reference-map)
- [Development history](docs/architecture/history.md) and [engineering evidence](docs/performance/evidence.md)

Game metadata and imagery are attributed in the product to their respective providers and rights holders.
