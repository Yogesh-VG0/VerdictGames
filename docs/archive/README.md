# Historical engineering reports

[Technical reference](../../DOCUMENTATION.md) · [Decision history](../architecture/decisions.md) · [Engineering evidence](../performance/evidence.md)

These reports describe the state at the time of testing. Branch names, approval status, hosting conditions and proposed changes can be historical. Use the technical reference for current guidance.

| Date | Material |
| --- | --- |
| 10 Nov 2026 | [Incident remediation](audits/2026-11-10/REMEDIATION.md) and [search/AI discovery](audits/2026-11-10/AI_DISCOVERY.md) |
| 11 Nov 2026 | [Sitemap build timeout investigation](audits/2026-11-11/SITEMAP_BUILD_FIX.md) |
| 14 Nov 2026 | [Audit validation](audits/2026-11-14/AUDIT_VALIDATION.md), [implementation report](audits/2026-11-14/IMPLEMENTATION_REPORT.md), [migration reconciliation](audits/2026-11-14/MIGRATION_RECONCILIATION.md), [recovery guidance](audits/2026-11-14/RECOVERY_RUNBOOK.md), [release proposal](audits/2026-11-14/RELEASE_PROPOSAL.md) and [Signal implementation](audits/2026-11-14/SIGNAL_IMPLEMENTATION.md) |
| 15 Nov 2026 | [Final candidate](audits/2026-11-15/FINAL_CANDIDATE.md) and [product refinement ledger](../audits/2026-11-15/PRODUCT_REFINEMENT.md) |
| Path-dependent evidence | [Migration and repair proposals](../audits/2026-11-14/proposals), [recorded SQL](../audits/2026-11-14/recorded-migrations), [local screenshot guide](../audits/2026-11-14/screenshots/README.md) and [tracked test receipts](../../output) |

The remaining `docs/audits/` paths are used by existing scripts, proposals or receipts. Historical setup and technical reference versions are available at the [pre-redesign commit](https://github.com/Yogesh-VG0/VerdictGames/tree/a36149bc6e3bf62773874719ee80c53e146e1d97). Private source data, encrypted recovery material, approvals and full infrastructure receipts reside in the operational evidence store.

## Documentation conventions

Use GitHub-relative links and native Mermaid for durable diagrams. Organize content around the reader's work. Keep local setup in the development guide, current topology and product reference in the technical reference, and dated decisions and measurements in their evidence records.

The layout draws on [GitHub README guidance](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-readmes), [GitHub diagrams](https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/creating-diagrams), [Diátaxis](https://diataxis.fr/), the [README Design Skill](https://github.com/Just-Agent/README-Design-Skill) and [Best-README-Template](https://github.com/othneildrew/Best-README-Template). [Mermaid](https://mermaid.js.org/), [Shields.io](https://shields.io/) and [Simple Icons](https://simpleicons.org/) support the GitHub visual treatment. [Lychee](https://github.com/lycheeverse/lychee) is an option for link checks.
