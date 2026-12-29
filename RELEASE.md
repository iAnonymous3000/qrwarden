# Release process

`npm run release:validate` requires complete public settings, a locally trusted commit from an approved maintainer and a clean checkout. It runs the source, build, reproducibility, release and browser checks. Hosted preflight and finalization both check GitHub verification and independently verify the signature on the Git object. The hosted build jobs rely on protected preflight. Manual checks still cover independent review, physical devices, live infrastructure, signing and deployment rehearsals.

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
| Domain | A lowercase hostname in a zone the operator controls, without a scheme or path. The development Pages address cannot serve as the DNS anchor. | The canonical host, TXT owner and eight Wrangler configurations. |
| Maintainers | A JSON array with at least two consenting people. Each entry contains only `name` and `email`. Use unique names and unique lowercase public contact addresses. Each must also work as a literal SSH signer. Before `@`, use lowercase ASCII letters, digits, `_`, `+`, `%` or `-`, with single dots between groups. Use a lowercase ASCII domain. Keep the input file outside the checkout. | The public roster in `release/constants.json`. The validator cannot establish consent or independent custody. |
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

## Enroll commit signers

Use a separate Ed25519 SSH signing key for Git commits. Keep the Minisign release key offline. The initial [signer list](release/commit-signers) has no keys, so releases are blocked. `release:prepare` does not enroll signers.

1. Register the [SSH signing public key on GitHub](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/adding-a-new-ssh-key-to-your-github-account). Have both maintainers independently confirm the owner's public roster email and the output of `ssh-keygen -lf path/to/key.pub` through an established channel. Retain the approved fingerprints outside the checkout.
2. Review a separate change to `release/commit-signers`. Use one line per public key in the form `email namespaces="git" ssh-ed25519 BASE64`, replacing the email and base64 with the verified values. Use LF line endings, no key comments, no wildcards and no duplicate keys. Lines starting with `#` are comments. Reviewers must compare both the roster and the keys with their independent records.
3. Configure Git's [SSH signing trust file](https://git-scm.com/docs/git-config#Documentation/git-config.txt-gpgsshallowedSignersFile) separately on each verifier, outside the checkout. Use a Git version with SSH signature support and OpenSSH with `ssh-keygen -Y`. Check `git verify-commit HEAD`, then `node scripts/release/verify-local-release-commit.mjs`. The latter binds the exact commit, principal and key fingerprint to its committed roster and signer list.
4. Rehearse landing the reviewed change under the actual branch rules. A signed branch tip does not sign a new merge, squash or rebased commit. Verify the final protected `main` commit itself, its signer and its CI attempt before dispatch. If the merge path cannot preserve an approved signature, stop. Keep the protections in place.
5. For removal or suspected loss, freeze releases, revoke local and GitHub trust, remove the public key through independent review and recheck the replacement commit and signer. Investigate previous approvals and invalidate affected candidates. Handle a release-key change separately under the [key-change procedure](docs/KEY_CHANGE.md).

## Candidate gate

1. Confirm name and domain clearance, operator and hosting disclosures, privacy contact and private reporting routes. Check the two maintainers’ consent, offline key, DNS fingerprint, dated changelog, eight generated configurations and [release evidence](docs/RELEASE_ACCEPTANCE.md), including real devices, screen readers and the [moderated comprehension study](docs/COMPREHENSION_STUDY.md). On the clean, signed commit, set `QRWARDEN_COMMIT`, `SOURCE_DATE_EPOCH`, `TZ`, `LC_ALL`, `LANG` and `umask 022` and install from the lockfile as in [Reproducible builds](REPRODUCIBLE_BUILDS.md#reproducible-builds). Run `npm run release:validate` in that same shell. Keep placeholder values until their owners supply the real decisions.
2. Dispatch the release workflow once from protected `main` at the approved commit. The preflight checks the GitHub signature, unused release identity, history protections, required approval with code owner review and stale review dismissal, and strict GitHub Actions checks. It reads the [approval for this run](https://docs.github.com/en/rest/actions/workflow-runs#get-the-review-history-for-a-workflow-run), requires a separate human account and records the main push CI run, attempt and browser-tested dist manifest. Before installing any project dependencies, it rebuilds the reference source archive from the exact Git objects.
3. Two read-only jobs build replicas with separate caches. Check the decoder package, reader WASM SHA-256 `98354cd653ca45dd875673c34ab4b0e995672f3eda758d6ab79a1ed8b77811f1`, licenses, source directions, MIME, cache rules, CSP, release marker, 2 MiB precache limit and absence of source maps and absolute paths. A fresh runner with no npm install compares both complete sets, the real dist members, the tested manifest and the reference source.
4. Only the two dedicated attestation jobs have OIDC and attestation write permissions. They download the checked replicas, verify every subject against the previously compared manifest and issue provenance and CycloneDX attestations. They run no checkout, build or downloaded script. The pinned GitHub CLI checks the signed statements against the hosted workflow, revision, protected ref, run and attempt, exact seven subjects and the local SBOM. Retain both distinct bundles from each `attestation-evidence-{first,second}-<run-id>-1` artifact before the seven-day expiry.
5. The final job checks the same reviewer, release context and CI attempt again. It reconstructs source on a fresh checkout and repeats the comparison against the screened digest. After the whole workflow succeeds, retain its final job’s **Approved archive manifest SHA-256** separately with the version, commit, run URL and attempt, CI evidence, approver, source and dist digests. Have both maintainers independently confirm the record. This digest covers the exact bytes of `qrwarden-X.Y.Z-archive.sha256`. Never derive the approval from a candidate download.
6. Use only `approved-unsigned-release-<run-id>-1`. Require an [independent rebuild outside GitHub](REPRODUCIBLE_BUILDS.md#independent-rebuild-before-signing) and record its manifest digest separately. Before using a key, both maintainers must [verify the unsigned set](SIGNING.md#check-the-unsigned-candidate-before-signing) offline against the independent record. Verify all ordinary files and any [key-change companion](docs/KEY_CHANGE.md) independently before upload and again from a clean draft download. Keep operational records outside the release. Deployment and publication require separate human decisions.

If any job fails, use a new dispatch and approval. Every job rejects reruns, including a partial retry. The CI attempt must stay unchanged through finalization. Do not combine artifacts across runs. Both maintainers must [retain the release evidence](docs/RELEASE_ACCEPTANCE.md#retain-release-evidence) before the workflow artifacts expire and check the public verification summary in the release notes.

The seven ordinary files share the prefix `qrwarden-X.Y.Z-`. Their suffixes are `source.tar.gz`, `dist.tar.gz`, `dist-files.sha256`, `archive.sha256`, `sbom.cdx.json`, `licenses.txt` and `changelog.md`. The first four also require detached `.minisig` signatures. A rotation or recovery adds a separately checked companion outside this eleven-file directory. Exercise the complete procedure independently before relying on it.

## Deployment state machine

Follow the [Cloudflare runbook](docs/DEPLOY_CLOUDFLARE.md) for the operator sequence, evidence and recovery. The only permitted use of `wrangler deploy` is the [one-time creation of an absent Worker](docs/DEPLOY_CLOUDFLARE.md#first-signed-beta-or-rehearsal) with signed assets and the closed bootstrap profile. It immediately assigns 100% of traffic to that version. Never use it on an existing Worker or with a public route.

For every release use only a safely extracted, remanifested copy of the signed dist archive and the repository-local Wrangler 4.177.0. Keep `wrangler versions upload` and `wrangler triggers deploy` separate. Capture exactly one NEW version ID and protected preview URL. Verify the preview before any public traffic change.

For repeat releases, first capture and byte-verify the single live 100-percent OLD version against the prior signed release using its own checkout. After checking the NEW preview, create an explicit OLD 100% / NEW 0% deployment. Smoke-test NEW through the exact version override and recheck ordinary traffic against OLD before promotion.

The first public deployment currently has no independently verified OLD artifact. Treat it as a signed beta or release rehearsal: verify it through a route-less Access-protected preview, deploy it while the canonical domain remains detached, and attach the domain only after preview success. Its failure rollback is Workers Domains API deletion of the captured immutable domain ID followed by exact absence readback. A later release may use that retained signed beta as OLD and complete the stable-v1 rollback drill; the initial launch itself must not be described as satisfying that gate.

Recheck OLD immediately before promotion. Promote NEW atomically to 100%, poll until exact, and run fresh-profile, installed/offline, live header/body, zero-egress, and update tests. On failure within the controlled window, roll back only to the still-independently-verified OLD. Always remove the release-specific Access policy, service-token activity, override headers, and preview URLs while preserving the persistent deny-by-default Access guards; arm and test the watchdog. A service worker already received by clients requires a forward corrective release even after infrastructure rollback.

Only after live verification succeeds should maintainers publish the immutable GitHub release and tag. Existing releases, assets, signatures, and tags are never replaced or deleted. Store operational version/deployment/Access IDs outside deterministic artifacts and update the rollback target.

## Stable v1 gate

Name and domain clearance must precede the first signed release because the canonical domain is compiled into the application.

Stable v1 additionally requires independent security and licensing reviews, physical current and previous platform testing with exact builds, reproducibility proof, signing ceremony, rollback and watchdog drills, permission and lifecycle tests, a 20-minute camera soak, 100 sequential image scans, and all documented acceptance gates on the exact signed candidate.

Rollback and watchdog drills cannot be satisfied by the first deployment: no independently verified OLD artifact exists yet, so the drills require a later release performed against a retained earlier signed artifact.
