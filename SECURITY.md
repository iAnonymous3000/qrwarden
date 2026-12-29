# Security policy

Reviewed 2026-12-27 (UTC) for v0.1.0 development builds.

## Private reporting

Sign in to GitHub and [report a vulnerability privately](https://github.com/iAnonymous3000/qrwarden/security/advisories/new). The repository’s **Security** tab also lists **Advisories → Report a vulnerability**. Follow [GitHub’s reporting instructions](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-privately). Never post the report in a public issue, pull request, discussion or commit.

Private reporting is enabled. [Issues](SUPPORT.md#questions-and-bug-reports) are public. The project has no verified fallback mailbox. If the form is unavailable, keep the details private until a working private route is available. For harassment or abuse, use the [conduct reporting options](CODE_OF_CONDUCT.md#enforcement).

Reports should contain affected revision/version, impact, minimal reproduction steps using synthetic data, and any suggested mitigation. Do not send secrets, signing material, personal data, production QR payloads, or unnecessary captured images.

## Maintainer checks

At the review date GitHub reported private reporting and secret scanning enabled. The private form redirected signed-out visitors to sign in. This checks routing only. Before a signed release, a non-admin and a receiving maintainer must independently confirm private delivery and notifications with a prearranged, content-free test. Verify and publish a separate fallback and escalation route, check [security.txt](public/.well-known/security.txt) before its expiry and repeat the check after any ownership or permission change.

Ordinary validation warns 60 days before the [security contact](public/.well-known/security.txt) expires. A missing, invalid or expired timestamp blocks a signed release. Follow [RFC 9116](https://www.rfc-editor.org/rfc/rfc9116.html#name-expires). Verify actual delivery and backup coverage before renewal. Use one `Expires` line with the full UTC timestamp and milliseconds. Verify the published file and record the next check independently of CI.

Before launch, publish the independent status address and a separately tested private fallback here. Both remain pending. Use the [account and incident checks](docs/DEPLOY_CLOUDFLARE.md#account-custody-and-incidents) and [urgent update procedure](docs/DEPLOY_CLOUDFLARE.md#urgent-updates) for a release hold or a service withdrawal. A signed download alone cannot authenticate a web session.

The repository owner is responsible for reviewing security alerts and proposed fixes until a second maintainer accepts that role. Review the private security inbox and Dependabot alerts each working day. Record triage and ownership privately. Reassign outstanding items and verify delivery to a named backup before an absence or release. If the alert or reporting channel is unavailable, pause releases and confirm access through the repository owner.

On 2026-12-27, GitHub reported automatic Dependabot security updates enabled. The [weekly version checks](.github/dependabot.yml) are separate. Require review of the actual dependency, lockfile, install scripts, provenance and affected code. Both CI audits block high and critical findings. Rebuild, repeat the relevant tests, confirm the resulting alert status and retain the decision. An automatic proposal does not authorize a merge.

## Response expectations

Maintainers aim to acknowledge a report within three business days, provide an initial triage within seven business days, and send progress updates at least every fourteen days while remediation is active. These are targets, not a bug-bounty or payment promise.

## Supported versions

Before the first signed public release, no version is supported for production use. After launch, only the latest stable release receives security fixes unless an advisory says otherwise. Stop releases if a signing key may be compromised. Follow [the signing procedure](SIGNING.md) and [the recovery checklist](docs/KEY_CHANGE.md) with an independent maintainer.

## Disclosure

Please allow maintainers a reasonable private remediation window. After a fix is published and users have had time to update, maintainers publish a permanent GitHub security advisory describing affected versions, impact, mitigations, fixed release, and credit when desired. Existing releases and signatures are never replaced or silently modified.
