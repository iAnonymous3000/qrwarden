# Security policy

Reviewed 2026-12-27 (UTC) for v0.1.0 development builds.

## Private reporting

Sign in to GitHub and [report a vulnerability privately](https://github.com/iAnonymous3000/qrwarden/security/advisories/new). The repository’s **Security** tab also lists **Advisories → Report a vulnerability**. Follow [GitHub’s reporting instructions](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-privately). Never post the report in a public issue, pull request, discussion or commit.

Private reporting is enabled. Issues are disabled, and the project has no verified fallback mailbox. If the form is unavailable, keep the details private until a working private route is available. For harassment or abuse, use the [conduct reporting options](CODE_OF_CONDUCT.md#enforcement).

Reports should contain affected revision/version, impact, minimal reproduction steps using synthetic data, and any suggested mitigation. Do not send secrets, signing material, personal data, production QR payloads, or unnecessary captured images.

## Maintainer checks

At the review date GitHub reported private reporting and secret scanning enabled. The private form redirected signed-out visitors to sign in. This checks routing only. Before a signed release, a non-admin and a receiving maintainer must independently confirm private delivery and notifications with a prearranged, content-free test. Verify and publish a separate fallback and escalation route, check [security.txt](public/.well-known/security.txt) before its expiry and repeat the check after any ownership or permission change.

Review both dependency audits in CI. GitHub reported automatic Dependabot security updates disabled at review time. The [weekly version checks](.github/dependabot.yml) are separate. Keep alerts monitored, review exact pins and rerun both audits after an update.

## Response expectations

Maintainers aim to acknowledge a report within three business days, provide an initial triage within seven business days, and send progress updates at least every fourteen days while remediation is active. These are targets, not a bug-bounty or payment promise.

## Supported versions

Before the first signed public release, no version is supported for production use. After launch, only the latest stable release receives security fixes unless an advisory says otherwise. A compromised signing-key event stops releases; [SIGNING.md](SIGNING.md) documents the required recovery contract and the tooling that must still be completed before a recovery release can proceed.

## Disclosure

Please allow maintainers a reasonable private remediation window. After a fix is published and users have had time to update, maintainers publish a permanent GitHub security advisory describing affected versions, impact, mitigations, fixed release, and credit when desired. Existing releases and signatures are never replaced or silently modified.
