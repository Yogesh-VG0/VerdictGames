# Staged edge storage

[Database dictionary](database-tables.md) · [Database behavior](database-behavior.md) · [Publication flows](../architecture/flows.md#catalogue-publication)

This reference describes the staged D1, Durable Object and PostgreSQL adjunct formats in the application repository. The PostgreSQL migration count covers the ordered incumbent migration directory. The fixtures and isolated hosted stores use separately reviewed bundles. Live Vercel and Supabase remain the production baseline.

## Public D1 catalogue and search

| Relation | Columns and keys | Role |
| --- | --- | --- |
| `game` | Text `id` primary key, unique `slug`, `title`, normalized `title_key`, `developer_key`, `publisher_key`, JSON text `card`, `detail`, `facets`, and integer `rank` with a unique index | Stores public scalar identifiers and bounded projections. The application UUID remains the identity even when slug or rank changes. |
| `facet` | Text `kind`, `key`, `game_id`, integer `rank`. Primary key `(kind, key, rank)`, reference to `game(id)`, no ROWID. | Walks bounded Browse or studio/publisher cohorts with indexed keyset continuation. |
| `game_search` | FTS5 `title_key`, `developer_key`, `publisher_key`; rowid aligns to `game.rank`. | Trigram candidate lookup in the base archive profile. |
| `search_source` | Integer primary key `ordinal`, JSON text `evidence`. | Supplemental ranked inputs. Ordinals only mean something within their matching generation. |
| `search_text` | Contentless FTS5 fields `title`, `developer`, `publisher`, `facets`, `shorts`; uses case-sensitive trigram tokenization and separate short-query encoding. | Collects a bounded relevance cohort and exact filter tokens before rank and page hydration. |

[Base schema](../../ops/catalogue/database/catalogue-d1.mjs) · [Supplemental search schema](../../ops/catalogue/database/search-source-index.mjs)

## Visibility, receipts and admission

| Relation | Schema and invariants |
| --- | --- |
| `visibility_epoch` | Singleton `slot`, integer nonnegative `epoch`, optional `active_generation`. Reserving a visibility command invalidates older certificates immediately. |
| `visibility_command` | Text primary key `command_id`, `game_id`, `actor_id`, `slug`, `action` in withdraw/restore, positive integer `expected_revision`, nullable unique `source_revision`. Partial indexes order and restrict unresolved work to one pending command per game. |
| `visibility_certificate` | Text generation primary key, manifest SHA-256 and nonnegative epoch. Bound to the generation plus the current withdrawal state at activation. |
| `source_mutation_barrier` | Command primary key, intent digest, nullable outcome, source transaction ID, receipt digest and bounded deletion list JSON. Keeps reserved time and optional reviewed automation evidence. Only one unresolved barrier may exist. |
| `source_deleted_game` | Text game identity primary key, slug and foreign-key-linked command. Visible as a deletion tombstone, even if an older generation still has content. |
| `visibility_denied_games`, `visibility_deleted_games` | Derived views for latest settled withdrawals and tombstones. The source mutation adjunct replaces the initial empty deletion view. |
| `dirty_delta_v1` | Distribution digest, game identity, kind in game/activity and serialized payload. Primary key across distribution, game and kind. |
| `dirty_delta_batch_v1` | Distribution digest and integer ordinal primary key, with batch digest. Atomic receipt makes a repeated or lost reply safe to reconcile. |
| `dirty_publication_receipt` | Singleton slot and serialized certification receipt in the generated artifact. |
| Durable Object `admission` | Singleton slot, text lane, integer UTC day/window, held work, permits and closed flag. One atomic decision admits or denies work. Reservations are conservative and are not refunded after an uncertain reply. |

[Visibility ledger](../../ops/catalogue/database/withdrawal-ledger.sql) · [Source barrier](../../ops/catalogue/database/source-mutation-barrier.sql) · [Dirty distribution](../../ops/catalogue/publication/distribute-dirty-catalogue.mjs) · [Admission schema](../../ops/catalogue/edge/read-admission.mjs)

## Separately installed PostgreSQL adjuncts

Dirty-capture SQL adds a UUID-keyed queue, source authority and publisher checkpoint. The reviewed mutation bundle has restricted automation identities, receipts bound to source transactions, and canonical slug ownership. Retention SQL requires acknowledged Cloudflare progress and a retention policy before pruning. These tables and indexes are scoped to the selected operational bundle and are separate from the ordered migration inventory.

[Dirty capture SQL](../../ops/catalogue/publication/catalogue-dirty-capture.sql) · [Mutation and alias ownership](../../ops/catalogue/transactions/guarded-source-mutations.sql) · [Retention SQL](../../ops/catalogue/publication/catalogue-outbox-retention.sql)

Storage formats do not authorize a publication. Certification and serving require exact current inventory, route and visibility verification, protected data exclusion, budget admission and a viable fallback.
