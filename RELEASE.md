# Release process

Releases fail closed. `npm run release:validate` rejects placeholder values for the deliberately public release constants — canonical domain, DNS release-key owner, maintainer roster, and Minisign public key — requires `git verify-commit HEAD` to succeed against the maintainer's local trust configuration, and runs the repository's automated local source, build, reproducibility, release, and browser gates. The hosted workflow verifies the commit signature with GitHub at preflight and again at finalization. Fresh build containers rely on the protected preflight. These commands do not collect or validate every external fact. The manual and hosted evidence gates below (protected `main`, a signed clean commit, rendered Cloudflare state, physical-browser evidence, independent review, hosted dual-build and attestation evidence, signing-ceremony evidence, and production-rehearsal evidence) remain mandatory for every release.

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

Before dispatch, inspect the effective rules on `main`, the `production-release` environment and its reviewers. [GitHub can create an environment without protection rules](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments). Require a main-branch policy, no administrator bypass and no self-review. A sole reviewer cannot approve their own dispatch. Arrange independent participation before attempting a release.

Complete the [canonical privacy notice](PRIVACY.md#canonical-service) with the operator. Replace each pending row, use an effective date in `YYYY-MM-DD` format and update the launch status in the introduction. The release gate checks for incomplete rows and invalid dates. A reviewer must verify the facts and test the contact route.

## Candidate gate

1. Confirm name and domain clearance, operator and hosting disclosures, privacy contact and private reporting routes. Check the two maintainers’ consent, offline key, DNS fingerprint, dated changelog, seven generated configurations and [release evidence](docs/RELEASE_ACCEPTANCE.md). Run `npm run release:validate` on the clean, signed commit. Keep placeholder values until their owners supply the real decisions.
2. Dispatch from `main`. Every job checks out the workflow revision. Preflight verifies a GitHub-verified signed commit at the current branch tip, unused version, effective history protections, required `validate` and `browser` checks and independent environment approval rules. It records the successful main push CI run, attempt and SHA-256 of its browser-tested dist manifest. The final job checks these again before downloading the two candidates. A retry that changes the CI attempt requires fresh approval.
3. Build two replicas with separate caches in the pinned container. Require both to match the browser-tested manifest before attestation. Verify the decoder package, reader WASM SHA-256 `98354cd653ca45dd875673c34ab4b0e995672f3eda758d6ab79a1ed8b77811f1`, MIME, cache rules, CSP, release marker, 2 MiB precache limit and absence of source maps and absolute paths. Check the archive members against that same manifest.
4. The dispatch workflow saves the provenance and CycloneDX bundles from each replica in separate `attestation-evidence-{first,second}-<attempt>` artifacts. Download and retain these alongside the workflow evidence before the seven-day retention period ends. They are separate from the public release set. The pinned GitHub CLI verifies both predicates against the exact hosted workflow, revision, protected ref and invocation. Each verified statement must cover the seven expected names and digests. The signed envelopes must match the two distinct replica records for each predicate. The CycloneDX predicate must match the local SBOM.
5. Finalization compares both file sets, their bytes and the tested manifest. It stops at an approved **unsigned** candidate. Follow [SIGNING.md](SIGNING.md) offline. Use a separately authenticated Minisign 0.12 executable and its independent `QRWARDEN_MINISIGN_SHA256`. Two people must verify the complete signed set before upload and again after downloading all eleven draft assets. Publication and deployment remain manual.

If a candidate job fails, start a fresh protected dispatch. Both replicas, their signed envelopes and the final verification must come from one run and attempt. Retrying only the failed job leaves evidence from different attempts.

The automated deterministic base set is `qrwarden-X.Y.Z-source.tar.gz`, `-dist.tar.gz`, `-dist-files.sha256`, `-archive.sha256`, `-sbom.cdx.json`, `-licenses.txt`, and `-changelog.md`. The source archive, dist archive, dist-files manifest, and archive manifest require `.minisig` signatures. The repository defines transition/recovery input schemas and validates operator input, but deterministic statement generation, candidate inclusion, and signature-set integration are still pending. Do not claim or publish a transition/recovery release until that tooling is implemented, reviewed, and exercised end to end.

## Deployment state machine

Follow `docs/DEPLOY_CLOUDFLARE.md` for the exact operator sequence, asset-bearing upload configs, asset-free trigger configs, machine-readable evidence, persistent Access preview guards, live byte/header verification, exact domain-ID detachment, rollback, and cleanup. `wrangler versions upload` and `wrangler triggers deploy` are separate operations; never substitute `wrangler deploy`, which creates a version and immediately sends it to production.

Capture and byte-verify the single live 100-percent OLD version against the prior signed release (or v1 bootstrap baseline). Upload only a safely extracted, remanifested copy of the signed dist archive with repository-local Wrangler 4.177.0. Capture exactly one NEW version ID and preview URL. Open the Access-protected preview window, create an explicit OLD 100% / NEW 0% deployment, and smoke-test NEW only through the exact version override.

The first public deployment currently has no independently verified OLD artifact. Treat it as a signed beta or release rehearsal: verify it through a route-less Access-protected preview, deploy it while the canonical domain remains detached, and attach the domain only after preview success. Its failure rollback is Workers Domains API deletion of the captured immutable domain ID followed by exact absence readback. A later release may use that retained signed beta as OLD and complete the stable-v1 rollback drill; the initial launch itself must not be described as satisfying that gate.

Recheck OLD immediately before promotion. Promote NEW atomically to 100%, poll until exact, and run fresh-profile, installed/offline, live header/body, zero-egress, and update tests. On failure within the controlled window, roll back only to the still-independently-verified OLD. Always remove the release-specific Access policy, service-token activity, override headers, and preview URLs while preserving the persistent deny-by-default Access guards; arm and test the watchdog. A service worker already received by clients requires a forward corrective release even after infrastructure rollback.

Only after live verification succeeds should maintainers publish the immutable GitHub release and tag. Existing releases, assets, signatures, and tags are never replaced or deleted. Store operational version/deployment/Access IDs outside deterministic artifacts and update the rollback target.

## Stable v1 gate

Name and domain clearance must precede the first signed release because the canonical domain is compiled into the application.

Stable v1 additionally requires independent security review, physical current and previous platform testing with exact builds, reproducibility proof, signing ceremony, rollback and watchdog drills, permission and lifecycle tests, a 20-minute camera soak, 100 sequential image scans, and all documented acceptance gates on the exact signed candidate.

Rollback and watchdog drills cannot be satisfied by the first deployment: no independently verified OLD artifact exists yet, so the drills require a later release performed against a retained earlier signed artifact.
