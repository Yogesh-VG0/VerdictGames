# Architecture and request flows

[Technical reference](../../DOCUMENTATION.md) · [Decisions](decisions.md)

## Production topology

Vercel owns the canonical WWW entry, and the apex redirects there. Vercel routes eligible anonymous game and developer documents and the catalogue sitemap to Cloudflare. PostgreSQL is the catalogue source and the private transaction store. Supabase Auth and Storage handle identity and avatars.

```mermaid
flowchart TD
    A["Apex domain"] -->|308| B["WWW on Vercel"]
    U["Browser"] --> B
    B --> C["Next.js pages and API handlers"]
    B -->|Scoped anonymous documents and catalogue sitemap| W["Cloudflare Worker"]
    W --> V["D1 visibility certificate"]
    W --> F["Static Assets"]
    W -.->|Certified expiry fallback| C
    C --> K["Next data cache"]
    C --> S["Supabase Auth and Storage"]
    K --> P["PostgreSQL catalogue"]
    C --> P
    C --> E["RAWG, IGDB, Steam, GX and stores"]
    C --> I["Compact catalogue Worker and D1 indexes"]
    T["Cloudflare Cron and GitHub App"] --> G["GitHub Actions on main"]
    G --> P
    G --> E
    G -->|Signed publication| W
    G --> I
```

## Public and private requests

Public cacheability is decided per route. Dependency timeout and a confirmed miss have distinct responses. The news fill and outage-copy behavior is described in the [technical reference](../../DOCUMENTATION.md#incumbent-application).

```mermaid
flowchart TD
    R["Request to Vercel"] --> P["Route and proxy policy"]
    P -->|Public and cacheable| C{"Fresh reusable result?"}
    C -->|Yes| O["Public response"]
    C -->|Miss or refresh| L["Bounded load and public projection"]
    L -->|Success| O
    L -->|Dependency failure| F["Eligible fallback or retryable error"]
    P -->|Private| A["Validate identity and authorization"]
    A -->|Allowed| D["Caller-scoped data or controlled mutation"]
    A -->|Denied| N["401 or 403"]
    D --> Z["Private no-store response"]
```

## Authentication

OAuth and email code flows converge on the Supabase session and app-side profile. Protected routes verify the current identity before accessing private data. Redirects remain bounded to trusted origins and relative application paths.

```mermaid
sequenceDiagram
    participant B as Browser
    participant N as Next.js Auth routes
    participant A as Supabase Auth
    participant P as PostgreSQL
    B->>A: Start sign-in or request an email code
    alt OAuth callback
        A-->>B: Redirect with authorization code
        B->>N: Request OAuth callback
        N->>A: Exchange code for session
        N-->>B: Set session cookies and redirect
    else Email verification or recovery
        B->>A: Submit one-time code
        A-->>B: Verified session or error
    end
    B->>N: Request account data or mutation
    N->>A: Verify caller identity
    N->>P: Load or update authorized data
    N-->>B: Private response
```

## Deployment and rollback

Both PR checks are required by branch protection. The provider's production state and hostname assignments require separate readback. A data change requires separate acceptance and rollback.

```mermaid
flowchart TD
    B["Branch from main"] --> P["Review pull request"]
    P --> Q["Quality and dependency checks"]
    P --> S["Security and browser regression"]
    Q --> M{"Required checks, review and release gate"}
    S --> M
    M -->|Accepted| G["Merge to main"]
    G --> V["Vercel Git production build"]
    V --> H["Verify READY commit, domains and smoke probes"]
    H -->|Rollback approved| R["Reassign prior verified deployment"]
```

## Target public delivery

This topology is staged. Worker-first routing allows request normalization, visibility, and generation enforcement before assets are returned. Static cases and D1 results are public. Private and unsupported routes retain the incumbent host.

```mermaid
flowchart TD
    U["Browser"] --> W["Worker-first router"]
    W -->|Private or unsupported| N["Incumbent Next.js on Vercel"]
    W --> V["Generation and withdrawal check"]
    V -->|Uncertified or withdrawn| X["Reject or use approved incumbent path"]
    V -->|Prepared document| A["Static Assets"]
    V -->|Supported public API| Q["Durable Object admission"]
    Q -->|Budget reserved| D["D1 public projection"]
    Q -->|Budget unavailable| R["Bounded fallback or retryable response"]
    N --> P["Supabase Auth, Storage and PostgreSQL"]
```

## Catalogue publication

The live publisher starts from an accepted inventory and source controls. The historical archive and outbox designs remain documented with their own status in [cutover history](../operations/offline-catalogue-cutover.md).

```mermaid
flowchart TD
    S["Accepted inventory and source controls"] --> C["Qualify discovery or provider evidence"]
    E["RAWG, IGDB and Steam"] --> C
    C -->|Eligible change| D["Prepare D1 delta, immutable assets and sitemap"]
    C -->|Deferred| N["Retain incumbent and record reason"]
    D --> H["Sign candidate, reserve writes and claim transition"]
    H --> A["Promote exact Worker and visibility certificate"]
    A --> V["Verify public paths, denial and indexed readback"]
    V --> R["Persist acceptance receipt"]
```

### Prepared outbox and withdrawal bridge

This diagram records the prepared live-capture design. The active guarded publisher uses the production source controls and D1 visibility ledger described in [Production operations](../operations/production.md#signed-publication-and-renewal).

```mermaid
sequenceDiagram
    participant M as Incumbent writer
    participant P as PostgreSQL
    participant W as Withdrawal coordinator
    participant D as D1 visibility ledger
    participant C as Publication worker
    M->>P: Submit catalogue mutation
    alt Ordinary metadata or activity
        P-->>M: Commit base data and capture evidence
    else Visibility reduction under enabled guard
        P-->>M: Roll back and signal barrier required
        M->>W: Start or resume reserved mutation
        W->>D: Reserve visibility barrier
        W->>P: Retry with proof and record receipt
        W->>D: Settle from committed source evidence
    end
    C->>P: Read settled range and reproject dirty keys
    C->>D: Verify withdrawals before generation certification
```

## Scheduled maintenance

Cloudflare Cron with a repository-scoped GitHub App dispatches the enabled owned slots. GitHub native events skip those slots. The workflow resolves authority before the durable claim and records maintenance outcomes separately from admission. [Live schedule](../operations/production.md#hosted-schedule)

```mermaid
flowchart TD
    N["GitHub native scheduled event"] --> O{"Owner for the UTC slot"}
    E["Cloudflare Cron and GitHub App"] --> O
    O -->|Correct owner and actor| F{"Fresh slot and workload gates"}
    O -->|Mismatch| S["Skip and retain reason"]
    F -->|Eligible| C["Durable claim where required"]
    F -->|Deferred or stale| S
    C --> J["Bounded maintenance job"]
    J --> P["Provider budgets and source updates"]
    J --> R["Job receipt and freshness report"]
    J -->|Eligible hosted slot| U["Signed publisher or renewal"]
```

## Recovery checkpoints

Use a sealed recovery candidate and an isolated restore. A PostgreSQL-only archive has narrower coverage than a coordinated recovery point.

```mermaid
flowchart TD
    A["Approved bounded capture"] --> D["Database snapshot"]
    A --> M["Auth, roles, settings, Vault and Storage evidence"]
    D --> S["Encrypt, hash and store privately"]
    M --> S
    S --> R["Download and restore in isolation"]
    R --> T["Verify schema, identity, objects and route behavior"]
    T --> G["Review exact recovery or rollback scope"]
```
