# Saved Steam panels

The saved discovery workflow can collect Steam news, achievements and system requirements outside website requests. It uses the existing hosted database and provider credentials. The Steam step can run when IGDB or RAWG discovery fails, provided dependency setup succeeded.

Set the repository variable VERDICT_COLLECT_STEAM_PANELS to 1 after the exact revision passes its required checks. The scheduled job accepts one first-attempt run per UTC day, including the authenticated discovery fallback. It reserves 16 Steam requests and selects at most four games in UUID order. Failed or interrupted attempts still consume the daily slot. The cursor skips failures and returns to the first game after reaching the end.

The publisher checks database pressure and storage before fetching. Each write checks public visibility, exact Steam ownership, catalogue revision and the previous saved row again inside the transaction. Provider redirects and requests outside the reserved app are rejected. A failed write leaves existing snapshots intact. Workflow receipts show the finished count and held games without printing credentials, SQL parameters or provider bodies.

The website can use VERDICT_SAVED_STEAM_PANELS=prefer after observing successful hosted receipts. Saved fresh data takes priority. Games outside current snapshot coverage keep their existing live provider requests. A value of 1 requires complete qualified coverage and makes every panel saved-only. The four-game daily collection tier cannot maintain all catalogue entries within the current 48-hour freshness policy. Do not use saved-only for the full catalogue at this tier. Use provider allowance, verified storage headroom, pressure and coverage receipts to qualify a larger cadence separately.

Unset the collection variable to stop scheduled writes. Unset the website variable to restore legacy reads. Both actions retain saved snapshots. Do not delete snapshots as a rollback measure.
