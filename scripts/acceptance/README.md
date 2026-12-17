# Local catalogue acceptance

Run from the product worktree with Node 24, the locked dependencies and a read-only closing catalogue SQLite file. Results go to output/acceptance. Keep captures, integration logs and catalogue extracts local. They can contain disposable test data and provider content.

1. Run `node scripts/acceptance/inventory.mjs`. It reads the earlier ROUTES.tsv and expands imports, including shared layout code. Source sites and fields are candidates for inspection. A dependency can be conditional or shared.
2. Run `node scripts/acceptance/integrity.mjs <catalogue.sqlite>` and `node scripts/acceptance/discovery.mjs <catalogue.sqlite>`. The latter creates a fresh in-memory index. Use `--visible-prices` for the smaller three-price baseline. No hosted D1 calls occur.
3. Use the Supabase CLI with VERDICT_TEST_SUPABASE_WORKDIR pointing to a disposable copy of the project's Supabase configuration and migrations. The harness requires project ID vg_accept_dec13, API on 127.0.0.1 port 55321 and Postgres on 55322. Isolate all other ports too. Use a local machine isolated from untrusted networks. Start the isolated stack, then run `node scripts/acceptance/seed-local.mjs <catalogue.sqlite>` once on an empty games table. Run `node scripts/acceptance/explore.mjs 2026-12-13`. Change the date to test a different reference day.
4. Set VG_LOCAL_MATRIX=1 only for `npm test -- src/lib/services/browse-matrix.test.ts`. This runs the service with a loopback-only fetch guard, real PostgREST and a pass-through Next cache. It tests returned predicates, uniqueness and declared exact totals. It does not reconstruct every normal Browse ranking.
5. Build and serve with `node scripts/with-local-supabase.mjs build` and `node scripts/with-local-supabase.mjs start` in the same disposable environment. Make Playwright resolvable via NODE_PATH with Chrome, Firefox and WebKit installed. Run browser.cjs, navigation.cjs and home.cjs under scripts/acceptance with Node. Pass the SQLite file to home.cjs. browser.cjs creates temporary accounts and lists and cleans them up. It reuses one verified profile response inside each stable browser context. Use the separate browser-security suite for credential changes. Allow the local login window to reset between runs. Use browser.cjs --retry only after a completed pass to repeat missing theme measurements. Keep prior logs for diagnosis.
6. Run `node scripts/acceptance/manifest.mjs` after all producers finish. The compressed JSON Lines file is the combined ledger. summary.json includes its SHA-256. Integration PASS lines are included if the named suite logs exist in .verification. A missing suite contributes no checks. Retain each run's input generation and date separately. A pass applies only to its assertion. Hosted results require separate evidence.
7. Stop the local server and the isolated CLI project when done. Preserve other projects, source fixtures, signed packages and deployment state.

## Anonymous hosted journey

Run `node scripts/acceptance/inventory.mjs` first. With Playwright available through NODE_PATH, choose one bounded run per invocation. Keep the inventory and output in private storage. The output path must be new.

```sh
node scripts/acceptance/journey.mjs http://127.0.0.1:8797 routes.json private.json chromium 360 light chrome
node scripts/acceptance/journey.mjs https://www.verdict.games routes.json public.json webkit 768 dark
```

The private target requires the isolated read-only bridge. Use the public target after traffic activation to check TLS and the exact apex redirect. Choose chromium, firefox or webkit, width 360, 768 or 1300 and theme light or dark. Omit the optional chrome channel for bundled browsers. Each fresh context permits up to 180 routed requests, plus the public apex probe. It checks Stardew Valley, the About page, signed metadata, artwork, creator links, real panel data, pagination, theme persistence and navigation. It does not authenticate or submit forms.

Failure exits nonzero. Retain failed runs too. The output contains browser traces suitable for serving.mjs. Require independently correlated Worker receipts, approved inventory, pins, catalogue checks and action evidence before declaring production acceptance. Browser checks alone never qualify CPU or publication.
