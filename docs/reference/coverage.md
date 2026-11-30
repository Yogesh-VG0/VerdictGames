# Documentation coverage

[Technical reference](../../DOCUMENTATION.md) · [Development history](../architecture/history.md)

The audit compares the historical README, technical reference and backend setup at `a36149bc` with the current documentation and implementation. The overview-only revision at `907b016` supplied navigation and accurate deployment boundaries. Detailed contracts now live in the linked references.

| Surface | Documented / found | Verification |
| --- | ---: | --- |
| JSON/API route files | 72 / 72 | Tracked App Router handlers. |
| Explicit HTTP methods | 89 / 89 | Export inventory includes the XML sitemap handler. Framework-supplied methods are outside the explicit count. |
| Historical exact API signatures | 46 / 46 | Each appears in the current contract reference. |
| App Router pages | 33 / 33 | Page inventory grouped by user-facing behavior and administrative purpose. |
| Migration-defined app tables | 29 / 29 | Clean PostgreSQL 18 replay with minimal Supabase-managed schema stand-ins. Includes 354 columns, 130 indexes and associated constraints. |
| Ordered migration files | 55 / 55 | Every committed SQL migration replayed and appears in order. |
| Replay functions, triggers and policies | 22 / 22, 27 / 27, 71 / 71 | Source-schema scope includes application-managed policies on Storage. One application view is documented. |
| React components | 59 / 59 | Tracked TSX components, including shared primitives. |
| Tracked scripts | 75 / 75 | Root commands, operational scripts, helpers and fixtures. Staged `ops/` command families are described separately. |
| Direct dependencies | 26 / 26 | Manifest entries paired with exact lockfile versions. |
| Pull requests through baseline | 62 / 62 | Git state ledger and chronological decision history. |
| Evidence entries | 71 | Records with numeric observations or workload counts across the two linked registers. Entries can contain multiple measures. |

The temporary section matrix covered **276 headings** across the three historical documents. Three were retained, 51 updated, 209 relocated, 12 superseded and one removed. The superseded material includes fixed scoring weights, earlier deployment and schema-bootstrap directions, and an outdated sitemap file path. Current setup documents the ordered migration ledger, explicit Auth flow, bearer-authenticated HTTP fallback and native GitHub Actions scheduler. The unsupported license heading was removed and provider attribution retained.

The database reference inventory is checked from committed migrations. Hosted installation, managed Auth and Storage internals and optional operational SQL packages have separate evidence. The performance record distinguishes isolated runs, archive measurements, hosted probes and live production observations. A matched live baseline is still unavailable for total GX offload savings, current catalogue edge performance, and production billing. Early release work without retained benchmark records is described in the development history.
