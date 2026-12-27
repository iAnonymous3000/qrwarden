# Release process

Releases fail closed. `npm run release:validate` rejects placeholder values for the deliberately public release constants — canonical domain, DNS release-key owner, maintainer roster, and Minisign public key — requires `git verify-commit HEAD` to succeed against the maintainer's local trust configuration, and runs the repository's automated local source, build, reproducibility, release, and browser gates. The hosted workflow independently verifies the exact commit signature once through GitHub in its protected preflight; fresh build containers rely on that successful preflight and do not require an unprovisioned local keyring. These commands do not collect or validate every external fact. The manual and hosted evidence gates below (protected `main`, a signed clean commit, rendered Cloudflare state, physical-browser evidence, independent review, hosted dual-build and attestation evidence, signing-ceremony evidence, and production-rehearsal evidence) remain mandatory for every release.

## Prepare the first release locally

Run `npm run release:status` on any branch to see all four local checks. It reads the current commit and supplies the reproducibility settings to its child processes. A pending item returns a nonzero exit code. The command leaves the branch, files, DNS and hosting unchanged. GitHub protection, independent review and device tests still need separate evidence.

Use `npm run release:prepare` for approved public inputs. Each option can be supplied on its own. The default prints the files that would change. Add `--write` only after reviewing the proposal. Run these examples from the repository root with the variables set to the real inputs.

~~~sh
npm run release:prepare -- --domain "$HOSTNAME_FOR_RELEASE"
npm run release:prepare -- --maintainers "$PUBLIC_ROSTER_JSON"
npm run release:prepare -- --public-key "$OFFLINE_PUBLIC_KEY_FILE"
npm run release:prepare -- --date "$APPROVED_RELEASE_DATE"
~~~

| Input | Decision | Local output |
| --- | --- | --- |
| Domain | A lowercase hostname in a zone the operator controls, without a scheme or path. The development Pages address cannot serve as the DNS anchor. | The canonical host, TXT owner and seven Wrangler configurations. |
| Maintainers | A JSON array with at least two consenting people. Each entry contains only `name` and `email`. Use unique names and unique lowercase public contact addresses. Keep the input file outside the checkout. | The public roster in `release/constants.json`. The validator cannot establish consent or independent custody. |
| Public key | The two-line QRWarden `.pub` file from the offline ceremony in [SIGNING.md](SIGNING.md). Keep private material offline. | The public key with LF line endings, the fingerprint and the matching well-known file. A configured key cannot be replaced through this command. |
| Date | A confirmed calendar date in `YYYY-MM-DD` format. Leave it unset while the release date is undecided. | Only the pending heading for the version in `package.json` changes. Existing dates cannot be overwritten. |

For example, after approving the hostname, use the following commands to write and review only that decision.

~~~sh
npm run release:prepare -- --domain "$HOSTNAME_FOR_RELEASE" --write
git status --short
git diff -- release/constants.json
npm run release:wrangler:check
npm run release:status
~~~

Review newly generated files as well as the tracked diff. The tool refuses to overwrite a locally edited generated file. It prints a proposed TXT record once the domain and key are available. Compare the fingerprint with the offline record independently. This procedure never sets a DNS record, creates a Worker, changes the Pages pause, signs, commits, pushes or publishes.

Before dispatch, verify that GitHub protects `main` and that the `production-release` environment has the intended reviewers and branch restrictions. [GitHub can create a referenced environment without protection rules](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments). A passing local check cannot establish either setting.

## Candidate gate

1. Require protected `main`, a clean signed commit, exact tool/action/container pins, matching version metadata, exactly one dated changelog heading for that version, current PSL/IANA snapshots, reviewed Unicode data, passing CI/security/browser/offline/no-egress gates, and successful `npm run release:validate`. Accessibility verification consists of an axe-core baseline (`tests/browser/accessibility.spec.ts`, run by the CI browser job) asserting no WCAG 2.1 A/AA violations across the home, review, confirmation-dialog, recovery, and privacy states, plus the hand-written assertions in `tests/browser/` (forced-colors rendering, the skip link, and view focus handoff) and manual keyboard, screen-reader, and reduced-motion checks. The automated baseline covers five states in the light theme only; the dark palette, the camera views, and the remaining informational views are still manual.
2. Build twice in isolated pinned environments and compare every unsigned byte. Verify decoder package integrity and the locked reader WASM SHA-256 `98354cd653ca45dd875673c34ab4b0e995672f3eda758d6ab79a1ed8b77811f1`.
3. Produce the normalized source/dist archives, dist-files manifest, archive manifest, CycloneDX SBOM, license report, and version changelog. Verify the closed artifact contract, headers, MIME, cache, CSP, release marker, 2 MiB precache limit, and absence of source maps/absolute paths.
4. The dispatch-only workflow creates GitHub SLSA provenance and CycloneDX attestations tied to each unsigned build, then reads them back before candidate approval. Verification fails closed unless each predicate has at least two distinct matching bundles whose subjects and SHA-256 digests are exactly the seven-file candidate and whose repository, commit, protected workflow identity, source ref, and hosted-runner policy match the release. Attestations do not replace Minisign.
5. The automated workflow stops after uploading a byte-identical approved unsigned candidate. Follow `SIGNING.md` offline, verify the complete signed set independently, upload draft artifacts and signatures, read them back, and reverify before any deployment or publication. Signing, signed-set finalization, upload readback, and publication are manual gates today.

The automated deterministic base set is `qrwarden-X.Y.Z-source.tar.gz`, `-dist.tar.gz`, `-dist-files.sha256`, `-archive.sha256`, `-sbom.cdx.json`, `-licenses.txt`, and `-changelog.md`. The source archive, dist archive, dist-files manifest, and archive manifest require `.minisig` signatures. The repository defines transition/recovery input schemas and validates operator input, but deterministic statement generation, candidate inclusion, and signature-set integration are still pending. Do not claim or publish a transition/recovery release until that tooling is implemented, reviewed, and exercised end to end.

## Deployment state machine

Follow `docs/DEPLOY_CLOUDFLARE.md` for the exact operator sequence, asset-bearing upload configs, asset-free trigger configs, machine-readable evidence, persistent Access preview guards, live byte/header verification, exact domain-ID detachment, rollback, and cleanup. `wrangler versions upload` and `wrangler triggers deploy` are separate operations; never substitute `wrangler deploy`, which creates a version and immediately sends it to production.

Capture and byte-verify the single live 100-percent OLD version against the prior signed release (or v1 bootstrap baseline). Upload only a safely extracted, remanifested copy of the signed dist archive with repository-local Wrangler 4.177.0. Capture exactly one NEW version ID and preview URL. Open the Access-protected preview window, create an explicit OLD 100% / NEW 0% deployment, and smoke-test NEW only through the exact version override.

The first public deployment currently has no independently verified OLD artifact. Treat it as a signed beta or release rehearsal: verify it through a route-less Access-protected preview, deploy it while the canonical domain remains detached, and attach the domain only after preview success. Its failure rollback is Workers Domains API deletion of the captured immutable domain ID followed by exact absence readback. A later release may use that retained signed beta as OLD and complete the stable-v1 rollback drill; the initial launch itself must not be described as satisfying that gate.

Recheck OLD immediately before promotion. Promote NEW atomically to 100%, poll until exact, and run fresh-profile, installed/offline, live header/body, zero-egress, and update tests. On failure within the controlled window, roll back only to the still-independently-verified OLD. Always remove the release-specific Access policy, service-token activity, override headers, and preview URLs while preserving the persistent deny-by-default Access guards; arm and test the watchdog. A service worker already received by clients requires a forward corrective release even after infrastructure rollback.

Only after live verification succeeds should maintainers publish the immutable GitHub release and tag. Existing releases, assets, signatures, and tags are never replaced or deleted. Store operational version/deployment/Access IDs outside deterministic artifacts and update the rollback target.

## Stable v1 gate

Name and domain clearance is not a stable-v1 item: the canonical domain is compiled into `release/constants.json`, so clearance blocks the first signed release and is listed there and in [README.md](README.md).

Stable v1 additionally requires independent security review, physical current and previous platform testing with exact builds, reproducibility proof, signing ceremony, rollback and watchdog drills, permission and lifecycle tests, a 20-minute camera soak, 100 sequential image scans, and all documented acceptance gates on the exact signed candidate.

Rollback and watchdog drills cannot be satisfied by the first deployment: no independently verified OLD artifact exists yet, so the drills require a later release performed against a retained earlier signed artifact.
