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

## Engineering highlights

- A matched **cold Recently Added fixture went from six database reads to two**, a 66.7% reduction for that test. Ranked candidate IDs are shared across pages and filters are reapplied during hydration. [Evidence](docs/performance/evidence.md#incumbent-application)
- The public sitemap returned **11,599 unique canonical URLs** in a production sample on 30 November 2026. The same run verified the apex redirect and anonymous session denial. [Evidence](docs/performance/evidence.md#production-observations)
- An **archive-based Cloudflare rehearsal** emitted 8,342 game pages and 3,201 developer hubs. Compact output cut the file count from 69,459 to 11,744. The public site continues to run on Vercel. [Evidence](docs/performance/evidence.md#cloudflare-and-portable-catalogue)

<p>
  <img src="https://img.shields.io/badge/Next.js-App%20Router-111827?logo=nextdotjs&amp;logoColor=white" alt="Next.js App Router">
  <img src="https://img.shields.io/badge/TypeScript-application-205A93?logo=typescript&amp;logoColor=white" alt="TypeScript application">
  <img src="https://img.shields.io/badge/Supabase-Auth%20%2B%20Postgres-176B52?logo=supabase&amp;logoColor=white" alt="Supabase Auth and Postgres">
  <img src="https://img.shields.io/badge/Cloudflare-catalogue%20rehearsal-9A4311?logo=cloudflare&amp;logoColor=white" alt="Cloudflare catalogue rehearsal">
</p>

## Architecture

```mermaid
flowchart TD
    Browser["Browser"] --> App["Next.js on Vercel"]
    App --> DB["Supabase Auth and PostgreSQL"]
    App --> Providers["IGDB, RAWG, Steam and GX"]
    Actions["GitHub Actions maintenance"] --> DB
    Actions --> Providers
```

Vercel serves the application and handles public caching. Supabase owns the catalogue and private transactions. GitHub Actions runs native maintenance. The staged Cloudflare design uses Worker-first delivery, Static Assets and D1 for certified public data. [Architecture and publication flow](docs/architecture/flows.md)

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

The live service uses Vercel and Supabase. Catalogue capture, D1 publication, the durable sitemap reader and the external scheduler each have separate activation requirements. The project targets **$0/month in infrastructure service charges**. [Deployment status](DOCUMENTATION.md#production-status) · [Decision history](docs/architecture/decisions.md)

Game metadata and imagery are attributed in the product to their respective providers and rights holders.
