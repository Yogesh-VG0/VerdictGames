# Verdict Games Catalogue Publisher integration privacy notice

This notice covers the private Vercel integration used by the Verdict Games project owner to verify catalogue publication.

The publisher reads its Vercel installation and permission scope, the selected project and deployment, the deployment status, and the production alias hostnames. It uses these details to verify the expected production release. Vercel responses can also contain installation-owner or deployment-creator identifiers. The publisher uses the installation owner identifier to confirm the expected Vercel team.

The integration client secret is stored in the protected GitHub Actions environment. GitHub Actions uses it to request short-lived Vercel access tokens during verification. The workflow reports check results and publication status. Vercel and GitHub handle requests and operational records under their own privacy terms. [Vercel privacy notice](https://vercel.com/legal/privacy-notice) · [GitHub privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement)

The project owner can revoke Vercel access by uninstalling the integration and remove the client secret from the GitHub environment. For privacy questions, use the support contact shown in the private integration details.
