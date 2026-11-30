# Local development

[Technical reference](../../DOCUMENTATION.md) · [Repository instructions](../../AGENTS.md)

## Get a local shell

Install Node.js 24 and npm 9 or later. Use the lockfile to reproduce CI dependencies.

```sh
npm ci --ignore-scripts
npm run dev
```

Open [localhost:3000](http://localhost:3000). Without a populated database, expect empty or fallback catalogue surfaces. To test a particular feature, use synthetic data or a dedicated development instance.

## Configure isolated services

With Docker available, run the Supabase CLI from the checkout root. The checked-in local config specifies API port 54321 and local PostgreSQL port 54322. Starting a fresh local stack applies the ordered migration chain. For further schema replay, use `scripts/test-migration-replay.mjs` on an isolated local instance. The active database bootstrap and route verification require migrations beyond the legacy `schema.sql` snapshot. [Local config](../../supabase/config.toml) · [CI replay](../../.github/workflows/security-regression.yml)

```sh
supabase start
node scripts/with-local-supabase.mjs build
node scripts/with-local-supabase.mjs start
```

The wrapper reads the local service status, checks for loopback services and starts the verification app at [127.0.0.1:3100](http://127.0.0.1:3100). For hot reload, copy [.env.example](../../.env.example) to `.env.local` and use local values. Access values stay in the local environment.

| Category | Names or source of truth |
| --- | --- |
| Browser config | `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` |
| Server data access | `SUPABASE_DB_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_AVATAR_BUCKET` |
| Optional provider integrations | `RAWG_API_KEY`, `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET`, `STEAM_API_KEY` |
| Optional admin uploads | `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` |
| Server-only roles and jobs | `ADMIN_EMAILS`, `CRON_SECRET`, repository variables consumed by the [native workflow](../../.github/workflows/scheduled-maintenance.yml) |
| Staged catalogue work | Settings described in the [catalogue runbook](../../ops/catalogue/README.md) and [scheduler handoff](../../ops/maintenance-cron/README.md). Leave these unset for routine development. |

Use the local mail inbox for confirmation/recovery checks. Provider OAuth requires the approved client/provider configuration and exact callback allowlists. Point the app at the same localhost hostname in Auth and browser checks to avoid split cookie origins.

## Verification commands

```sh
npm test
npx next typegen
npx tsc --noEmit
npm run lint
npm audit --audit-level=high
node scripts/build-isolated.mjs
node --test scripts/lib/steam-player-batch.test.mjs scripts/lib/maintenance-pressure.test.mjs
node --test ops/catalogue/publication/*.test.mjs
node --test ops/maintenance-cron/scheduler.test.mjs
```

`scripts/build-isolated.mjs` builds with isolated configuration. From a writable disposable checkout, use the exact [security workflow](../../.github/workflows/security-regression.yml) for the database, migration, browser, Auth and restore integration tests. Test counts and browser scope belong to the exact run and its fixture.

## Configure a hosted environment

Read the [current deployment and maintenance procedure](../../DOCUMENTATION.md#deployment-and-maintenance) before preparing hosted changes. Pin the environment and commit. Match Auth site and callback URLs to the intended domain. Keep server credentials in the provider's secret store. Configure Storage and policies through the reviewed migration sequence. Record the exact environment, failed checks and upgrade decisions in the release evidence.
