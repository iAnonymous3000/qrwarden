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

Before dispatch, the operator runs `npm run release:policy` with a read-capable GitHub CLI account and keeps the [settings evidence](docs/REPOSITORY_POLICY.md). Require immutable releases, strict CI, protected history and an approved pull request with code-owner review on the release branch. Enroll a second consenting maintainer with appropriate access before enforcing that rule. Inspect CODEOWNERS coverage and the actual review on the frozen change. [GitHub environments can start unprotected](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments). Require a main-only environment without administrator bypass or self-review. A different eligible person must approve this dispatch.

Complete the [canonical privacy notice](PRIVACY.md#canonical-service) with the operator. Replace each pending row, use an effective date in `YYYY-MM-DD` format and update the launch status in the introduction. The release gate checks for incomplete rows and invalid dates. A reviewer must verify the facts and test the contact route.

## Candidate gate

1. Confirm name and domain clearance, operator and hosting disclosures, privacy contact and private reporting routes. Check the two maintainers’ consent, offline key, DNS fingerprint, dated changelog, seven generated configurations and [release evidence](docs/RELEASE_ACCEPTANCE.md). Run `npm run release:validate` on the clean, signed commit. Keep placeholder values until their owners supply the real decisions.
2. Dispatch the release workflow once from protected `main` at the approved commit. The preflight checks the GitHub signature, unused release identity, history protections and strict GitHub Actions checks. It reads the [approval for this run](https://docs.github.com/en/rest/actions/workflow-runs#get-the-review-history-for-a-workflow-run), requires a separate human account and records the main push CI run, attempt and browser-tested dist manifest. Before installing any project dependencies, it rebuilds the reference source archive from the exact Git objects.
3. Two read-only jobs build replicas with separate caches. Check the decoder package, reader WASM SHA-256 `98354cd653ca45dd875673c34ab4b0e995672f3eda758d6ab79a1ed8b77811f1`, licenses, source directions, MIME, cache rules, CSP, release marker, 2 MiB precache limit and absence of source maps and absolute paths. A fresh runner with no npm install compares both complete sets, the real dist members, the tested manifest and the reference source.
4. Only the two dedicated attestation jobs have OIDC and attestation write permissions. They download the checked replicas, verify every subject against the previously compared manifest and issue provenance and CycloneDX attestations. They run no checkout, build or downloaded script. The pinned GitHub CLI checks the signed statements against the hosted workflow, revision, protected ref, run and attempt, exact seven subjects and the local SBOM. Retain both distinct bundles from each `attestation-evidence-{first,second}-<run-id>-1` artifact before the seven-day expiry.
5. The final job checks the same reviewer, release context and CI attempt again. It reconstructs source on a fresh checkout and repeats the comparison against the screened digest. After the whole workflow succeeds, retain its final job’s **Approved archive manifest SHA-256** separately with the version, commit, run URL and attempt, CI evidence, approver, source and dist digests. Have both maintainers independently confirm the record. This digest covers the exact bytes of `qrwarden-X.Y.Z-archive.sha256`. Never derive the approval from a candidate download.
6. Use only `approved-unsigned-release-<run-id>-1`. Before using a key, both maintainers must [verify the unsigned set](SIGNING.md#check-the-unsigned-candidate-before-signing) offline against the independent record. Verify all ordinary files and any [key-change companion](docs/KEY_CHANGE.md) independently before upload and again from a clean draft download. Keep operational records outside the release. Deployment and publication require separate human decisions.

If any job fails, use a new dispatch and approval. Every job rejects reruns, including a partial retry. The CI attempt must stay unchanged through finalization. Do not combine artifacts across runs.

The seven ordinary files share the prefix `qrwarden-X.Y.Z-`. Their suffixes are `source.tar.gz`, `dist.tar.gz`, `dist-files.sha256`, `archive.sha256`, `sbom.cdx.json`, `licenses.txt` and `changelog.md`. The first four also require detached `.minisig` signatures. A rotation or recovery adds a separately checked companion outside this eleven-file directory. Exercise the complete procedure independently before relying on it.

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
