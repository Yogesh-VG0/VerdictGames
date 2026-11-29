# Catalogue operations

Use the application commit that passed deployment checks. Keep source anchors, recovery archives, publication journals and credentials in private storage. The tools in this directory run on demand. The native scheduler retains ownership until the separate scheduler handoff passes acceptance.

Stage the reviewed sitemap, Newest, dirty capture and mutation guard SQL with `prepare-tokyo-destination.mjs stage <checkout> <commit> <new-private-directory>`. Its `run-local` mode accepts a dedicated loopback database only. Use `prepare-project-recovery.mjs` for sealing staged recovery files and verifying a downloaded copy. Complete the restore and parity checks independently before acting on a backup.

After the ordinary and essential windows pass and the initial writer fence is approved, use the restricted source login for `capture-initial-public-projection.mjs capture <anchor> <reviewed-sha256> <private-journal>`. Each invocation checks the reviewed receipt and live paging, then reads one bounded UUID page. The anchor contains the independent checkpoint, source project, authority UUID and cutoff. Assemble the complete pages and run `seal-initial-public-projection.mjs` against the independently reviewed current snapshot. If the authority or cutoff changes, obtain a new reviewed anchor. Do not complete a journal with pages from a different source window.

Use the reconciled generation and existing D1 receipts for `build-current-public-documents.mjs` and `build-current-prepared-worker.mjs`. Use the `--incumbent-route` build only with the reviewed source authority, withdrawal ledger, protected hosted origin checks, Auth boundary and Free-plan admission. Keep the previous certified generation and verify its denials again before rollback. `prepare-current-related.mjs` produces the scoped public archive assets without querying the database or providers.

The quality workflow checks catalogue publication, withdrawal handling, alias ownership, evidence archiving and scheduler ownership. Run the required hosted checks before routing real traffic or activating a writer.
