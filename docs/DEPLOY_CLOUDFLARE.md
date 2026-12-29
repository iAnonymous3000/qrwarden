# Cloudflare release operations

## Current Pages project

A push to `main` starts GitHub Actions and a Pages build. The public development site at `qrwarden.pages.dev` keeps serving its previous build while [the Pages script](../scripts/release/pages-ci.mjs) waits. The Pages label “production” refers to this unsigned site. The signed release process below is separate.

1. Pages verifies the script against a SHA-256 pin stored in its build command. The script checks the branch and checked-out commit, then reads [public GitHub workflow runs](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-repository) for that exact `main` push. It requires a successful CI run, successful `validate` and `browser` jobs and success for every other returned push workflow and job. PRs and manual runs cannot substitute for push CI.
2. Once GitHub confirms success and the commit is still current, Pages installs the locked dependencies and builds. The [distribution manifest](../REPRODUCIBLE_BUILDS.md) must match the digest from the browser job’s successful **Verify Pages manifest** step. Pages checks the workflow attempts and the head of `main` again before finishing.
3. Missing evidence, skipped or failed jobs, a superseded revision, a changed attempt or a digest mismatch blocks publication. Both the shipped tree and toolchain must pass the high-severity advisory checks.
4. [Development readback](../.github/workflows/pages-readback.yml) runs after successful push CI. It rebuilds the exact main revision with the Pages install policy, compares the digest with all four [browser jobs](../CONTRIBUTING.md#reproduce-a-ci-browser-job) and waits up to eight minutes for the new release header. It checks every public file, the HTML redirects, `/_headers`, absent source maps, missing scripts, styles, WASM and nested routes. A missing asset must return the verified inert 404 document with `Cache-Control: no-store`. This is a check after publication. A failure requires investigation and, if needed, rollback. For a local recheck on the current clean `main`, export `QRWARDEN_COMMIT="$(git rev-parse HEAD)"`, run `npm run build` and then `npm run verify:pages`.

Pages serves one [host-specific header](https://developers.cloudflare.com/pages/configuration/headers/) on `https://qrwarden.pages.dev/*`. The build and readback require `X-Robots-Tag: noindex` there even after release identity is configured. [Workers supports the same host syntax](https://developers.cloudflare.com/workers/static-assets/headers/). The files stay identical across hosts. This is a request to crawlers, never an access restriction.

The initial root poll waits only for a well-formed prior release ID. If the post-push sweep then finds a single different, well-formed release header on a non-root file with otherwise exact bytes and policy, it warns with the two release IDs, waits 15 seconds and repeats **all** routes once. A second discrepancy, drift at the root, a bad body or policy, a network error or an invalid marker fails. Scheduled, manual and signed checks never retry a mixed sweep. Unknown header contents are withheld from logs. Investigate repeated transient warnings even when the second sweep passes.

The same readback runs at 00:17, 06:17, 12:17 and 18:17 UTC. Checks for one commit run in sequence. Before installing dependencies, a scheduled run can wait through 16 one-minute polls for that exact push to finish CI. Both triggers require the same CI attempt and digest before and after the rebuild and after the live checks. Missing or failed CI, a stale deployment or a mismatch fails the check. Monitor [the workflow history](https://github.com/iAnonymous3000/qrwarden/actions/workflows/pages-readback.yml) for failures and missed runs. [GitHub can delay or drop schedules](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule) and disables them after 60 days of inactivity in a public repository. Investigate a gap, recheck locally and re-enable the workflow if needed. This samples the development site from one runner. Signed deployments require the separate watchdog below.

### Detect a missing schedule

From a separate provider, use a reviewed checkout and the pinned Node.js runtime to run `node scripts/release/check-pages-monitor.mjs` every 30 minutes. It needs no credentials or dependencies. Allow public GitHub API reads. Set a two-minute timeout. Route a nonzero exit or 65 minutes without a completed invocation to both operators through an independently administered alert channel. Configure the scheduler and recipients outside this repository. This command does not send alerts by itself.

The monitor requires an active workflow, a successful scheduled main run created within eight hours and the matching readback job, attempt and all required steps. While the newest run is pending, the preceding success must still be fresh. A rerun cannot refresh an old creation time. A new installation stays unverified until its first scheduled success. To commission it, exercise a stale run, a failed job and a stopped external scheduler. Confirm both recipients see each failure and the recovery. A recent GitHub run alone cannot establish the current state of the live files.

The unsigned host uses permanent HTML redirects. Its observed Cloudflare failure-reporting policy is [disclosed](../PRIVACY.md#network-traffic) and checked separately. The signed Workers verifier still rejects any reporting endpoint. Before relying on the deployment gate, confirm the build command, branch controls, project access, deployment permissions and pin in the account. Public responses alone cannot prove those settings.

### Project settings

- In **qrwarden**, use `main` as the production branch, enable automatic production deployments and keep preview branch deployments set to `none`. Cloudflare Access separately restricts `*.qrwarden.pages.dev` to the project operator. Verify that a signed-out visit to a deployment URL redirects to Access and the public root loads without signing in.
- Build from the repository root into `dist`. Set the production [build variable](https://developers.cloudflare.com/pages/configuration/build-image/#skip-dependency-install) `SKIP_DEPENDENCY_INSTALL=1` so the gate runs first. No GitHub or Cloudflare credential is needed by the script.
- For a reviewed script update, run `shasum -a 256 scripts/release/pages-ci.mjs` on the approved checkout. Replace `<digest>` below with the 64 hexadecimal characters and use the resulting command in Pages. An outdated pin stops the next build. Review the change before updating the pin.

```sh
echo '<digest>  scripts/release/pages-ci.mjs' | sha256sum -c - && node scripts/release/pages-ci.mjs
```

### Changes to the pinned build command

The checked-in gate currently stops on the first unavailable GitHub response. Keep the deployed build command and the exact bytes of `scripts/release/pages-ci.mjs` in sync. For the proposed one-retry change, independently test a transient error, two failures, rate limits, redirects and bad evidence on the reviewed revision. During a short deployment freeze, record the previous command, confirm no build is in flight, set the reviewed new digest and merge only that revision. Check the build log, revision and every served file. On failure restore a matched script and command pair under review. Never drop the digest check to get a build through.

### If an update is blocked

Check the Pages log and the matching GitHub push run. The script polls once a minute for up to 16 minutes to leave time for the build within the [Pages time limit](https://developers.cloudflare.com/pages/platform/limits/). If GitHub is unavailable or rate-limited, or CI finishes too late, retry the Pages build for the current `main` commit once the checks are green. If a CI attempt was incomplete, re-run **all jobs** to provide a complete attempt. Check any digest mismatch before retrying.

The gate covers Git-integrated builds. Privileged direct uploads and rollbacks are separate operator actions. For an approved manual update, use only the exact revision and files verified by CI. Check the public files and `X-QRWarden-Release` header after publication, test offline use, and retain the previous deployment for rollback.

See Cloudflare’s [branch build controls](https://developers.cloudflare.com/pages/configuration/branch-build-controls/) and [preview deployment access](https://developers.cloudflare.com/pages/configuration/preview-deployments/).

## Planned canonical service

The remaining procedures cover a future signed release using Cloudflare Workers Static Assets. The unsigned Pages build cannot serve as a signed rollback baseline.

### Account custody and incidents

Before accepting public traffic, two people must check the repository, hosting, registrar, authoritative DNS, alerting and recovery email accounts. Enroll hardware security keys, keep a separate backup under controlled custody and test sign-in and recovery without disclosing secrets. Review [GitHub authentication methods](https://docs.github.com/en/authentication/securing-your-account-with-two-factor-authentication-2fa/configuring-two-factor-authentication), [Cloudflare account protection](https://developers.cloudflare.com/fundamentals/account/account-security/2fa/), delegated roles, active sessions, tokens, recovery paths, DNSSEC status and change alerts. Record the coverage, exceptions, verifier and date. An unverified account or a recovery path controlled solely by the primary operator leaves this gate open. Repeat at handover and before promotion.

### Installed development copies

Keep control of `qrwarden.pages.dev`, its project and the old service-worker
scope. A different hostname has its own installation, permissions and caches.
Do not release the old origin for reuse or redirect its requests to production.
An offline copy can keep running a previously installed build.

1. Until a signed service is live, keep the development notice, **About**
   guidance, source links, security reporting route and scheduled readback.
   Never show an unverified destination as the new installation.
2. After both maintainers verify the canonical deployment, publish the exact
   hostname and the matching release notes through the reviewed project
   channels listed under [urgent updates](#urgent-updates). Ship the same plain-text instruction in a reviewed update on
   the old origin. Do not forward shares, URL parameters, clipboard data,
   scan contents, credentials or permissions. Retain the local recovery path.
3. Ask visitors to finish their scans, open the independently confirmed
   address online, install there and wait for **Ready offline**. Check an
   offline cold launch and a fresh scan before removing the old installation.
   Explain that clearing the old site's data removes its cache and preferences.
4. Rehearse with a previously installed copy while offline, during reconnect,
   and with both origins open. Confirm that a missed update leaves the old
   copy visibly separate once updated, and that no old request reaches the new
   host. Record the support period, notice date, owner and retirement decision.
   Keep a controlled recovery notice and avoid an automatic cross-origin jump.

## Hard stops

Do not create the canonical deployment until all of these values are real and reviewed:

- a public, operator-controlled custom domain. Preparation rejects special-use names, `.arpa`, `.internal` and Cloudflare's shared Pages and Workers hostnames. Check ownership separately.
- the public Cloudflare account ID in `release/constants.json`;
- two public maintainer identities and an [approved commit signer](../RELEASE.md#enroll-commit-signers);
- the offline-generated Minisign public key and its fingerprint;
- the matching well-known public key and DNSSEC TXT value;
- the responsible operator, privacy effective date, request-metadata handling and retention, privacy-rights process, and contact route.

Never deploy the repository's ordinary `dist/` directory to the canonical service. A development build may contain the all-zero commit marker and placeholder release identity. Upload only the freshly extracted, remanifested bytes from the signed release archive.

The initial public deployment must be described as a signed beta or release rehearsal. With no independently verified OLD deployment, it cannot satisfy the stable-v1 rollback gate. After that signed beta has been verified and retained, a later release can use it as OLD and exercise the complete OLD 100% / NEW 0% state machine.

## One-time account and zone preparation

1. Add the canonical zone to Cloudflare and complete nameserver activation.
2. Enable DNSSEC and verify the parent DS record before relying on the release-key TXT record.
3. Enable Always Use HTTPS, require a minimum of TLS 1.2, and preserve the signed `Strict-Transport-Security: max-age=31536000; includeSubDomains; preload` response header. The `includeSubDomains; preload` directives commit the entire registrable canonical domain, including every subdomain, to HTTPS; confirm that commitment is acceptable for the zone before the first deployment, because preload-list inclusion is slow to reverse.
4. Disable every feature listed in `release/cloudflare-baseline.json`, including Workers Builds and Git integration, Workers Logs and observability, Network Error Logging, Web Analytics, Zaraz, Rocket Loader, email obfuscation, and content or script injection.
5. Create no KV, R2, D1, Durable Object, Queue, service binding, runtime secret, server entry point, or application route handler.
6. Create no Cache Rule that overrides the signed `Cache-Control` values and no Transform Rule that mutates a signed body or required header.
7. Create a least-privilege deployment API token scoped only to the QRWarden account and canonical zone. Set it through `CLOUDFLARE_API_TOKEN`; never place it in a command argument, source file, release artifact, or retained shell transcript.
8. Create or identify the account's single persistent Cloudflare Access application whose destination is `all_preview_workers`. Keep only a catch-all Block policy attached so unknown previews are denied. If the account is shared, coordinate with the existing application's owners instead of replacing it. Never attach a QRWarden Service Auth policy to this account-wide application because that would grant the release token access to unrelated Worker previews.
9. After [detached creation](#first-signed-beta-or-rehearsal), once both maintainers have read back the Worker’s immutable `worker_tag`, create a second persistent Access application with destination `preview_worker` for that exact Worker. Keep a catch-all Block policy attached. For each release window, add a short-lived Service Auth policy and token only to this QRWarden-specific application; Service Auth is evaluated before Block, and the specific destination takes precedence over the account-wide guard. Read back both persistent applications and their exact destinations before opening previews. Never delete either persistent application or its Block policy during routine QRWarden cleanup.

Read the response headers back from every preview and canonical hostname used in a release. `NEL`, `Report-To`, and `Reporting-Endpoints` must all be absent. The generated `_headers` file requests detachment, but it is not evidence that a platform-level reporting feature stayed disabled: Cloudflare can add headers after the static-asset layer. If any reporting header is present, stop, disable Network Error Logging or the equivalent account/zone feature, and repeat live verification until the exact response is free of reporting endpoints.

At steady state, `_qrwarden-release-key.<canonical-domain>` has exactly one TXT value: the 64-character lowercase SHA-256 fingerprint from `release/constants.json`. The logical TXT value has no prefix, whitespace, or embedded key material. DNSSEC validation is mandatory. A planned rotation temporarily publishes exactly the predecessor and successor fingerprints as separate values.

## Generated Wrangler configurations

Use [local release preparation](../RELEASE.md#prepare-the-first-release-locally) to derive the TXT owner and all eight configurations from the approved [custom domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/). Review the files and run `npm run release:wrangler:check` before committing them. Writing these files does not change any Cloudflare setting. The profiles that enable previews apply only to the separate controlled release window described below.

Their roles are intentionally narrow:

| Configuration | Assets | Canonical domain | Preview URLs | Use |
| --- | --- | --- | --- | --- |
| `wrangler.jsonc` | enabled | attached | disabled | canonical production asset-upload shape |
| `wrangler.bootstrap.jsonc` | enabled | absent | disabled | one-time creation of a missing Worker with signed assets |
| `wrangler.release.jsonc` | enabled | attached | enabled | repeat-release version upload |
| `wrangler.preview.jsonc` | enabled | absent | enabled | first-release version upload before launch |
| `wrangler.triggers.production.jsonc` | absent | attached | disabled | retain production, close previews, and inspect live state |
| `wrangler.triggers.release.jsonc` | absent | attached | enabled | repeat-release triggers, traffic deployment, and rollback |
| `wrangler.triggers.preview.jsonc` | absent | absent | enabled | first-release triggers and initial traffic deployment |
| `wrangler.triggers.closed.jsonc` | absent | absent | disabled | close previews only after the custom domain is confirmed absent |

Reserve `wrangler.bootstrap.jsonc` for the first detached deployment only. Use the three other asset-bearing configs only with `wrangler versions upload`. Use trigger-only configs with `wrangler triggers deploy` and with every version or deployment command that does not upload bytes. Trigger-only configs deliberately omit `assets`, so a clean verification machine never falls back to or validates a checkout-local `dist/`.

`wrangler triggers deploy` is currently experimental and is separate from `wrangler versions upload`. Always run its dry run, apply it, and then read back preview, workers.dev, and custom-domain state. Omitting `routes` does not detach a custom domain already present on Cloudflare; emergency unpublish must use the exact domain ID and the Workers Domains API procedure below. A configuration file is intent; Cloudflare's returned state is evidence.

## Release workspace and evidence

Use a dedicated shell in a clean checkout. Supply `APPROVED_VERSION` and `APPROVED_COMMIT` from the independently retained approval record. Set `ARTIFACTS` to the absolute signed artifact directory. Choose separate, new absolute paths for `STAGE` and `EVIDENCE` outside the checkout. Use the repository-local Wrangler.

```sh
set +x
set -euo pipefail
umask 077

W=./node_modules/.bin/wrangler
ACCOUNT_ID="$(jq -er '.cloudflare.accountId' release/constants.json)"
WORKER="$(jq -er '.product.workerName' release/constants.json)"
CANONICAL_DOMAIN="$(jq -er '.production.canonicalDomain' release/constants.json)"
VERSION="$(jq -er '.version' package.json)"
COMMIT="$(git rev-parse HEAD)"
test "$VERSION" = "$APPROVED_VERSION"
test "$COMMIT" = "$APPROVED_COMMIT"
test -z "$(git status --porcelain=v1 --untracked-files=all)"
node scripts/release/verify-local-release-commit.mjs
npm run release:wrangler:check
RELEASE_ID="v$VERSION+$COMMIT"
ORIGIN="https://$CANONICAL_DOMAIN"

test "$($W --version)" = "$(node -p "require('./package.json').devDependencies.wrangler")"
test -d "$ARTIFACTS"
test ! -e "$STAGE"
test ! -e "$EVIDENCE"
mkdir -m 700 "$STAGE" "$EVIDENCE"

cloudflare_api() {
  printf 'header = "Authorization: Bearer %s"\n' "$CLOUDFLARE_API_TOKEN" |
    curl --config - "$@"
}
```

Never enable shell xtrace in the release shell. The `cloudflare_api` helper streams the authorization header to curl over stdin; it does not expand the token into curl's process arguments or write it to a temporary file. Keep the Cloudflare token, Access service-token secret, zone ID, Access IDs, version IDs, deployment IDs, preview URLs, and Wrangler machine output outside public source. Use `WRANGLER_OUTPUT_FILE_PATH` for machine-readable Wrangler evidence.

## Verify and stage the signed dist

On a clean release-verification machine, [verify the downloaded draft against the independently retained approval digest](../SIGNING.md#verify-an-ordinary-signed-set) before extraction. Stop on any failure or missing evidence. Use that same verified set for staging.

Inspect the signed tar before extracting it. It must contain exactly one `qrwarden-$VERSION-dist/` root; normalized relative UTF-8 paths; only directories and regular files; no duplicate paths, links, devices, absolute paths, `..`, or unexpected modes. Extract into the new private staging directory without restoring archive ownership or broader permissions, then rename the extracted root to `$STAGE/dist`.

Regenerate the manifest from the extracted tree and require byte equality with the signed manifest:

```sh
node scripts/release/generate-dist-files-manifest.mjs \
  --dist "$STAGE/dist" \
  --contract release/artifact-contract.json \
  --output "$STAGE/recomputed-dist-files.sha256"

cmp \
  "$ARTIFACTS/qrwarden-$VERSION-dist-files.sha256" \
  "$STAGE/recomputed-dist-files.sha256"
```

Do not modify `$STAGE/dist` after this comparison. Use that exact directory for upload and every live verification.

## Live verification and preview credentials

The verifier compares each file to the staged bytes. It checks the redirects for `/index.html` and `/404.html` with and without a query. Both must preserve the query. Workers must return 307 and Pages must return 308. The public `/404` route serves the verified HTML document with status 200.

Missing resources include `/_headers`, source maps, scripts, CSS, WASM and nested paths. On signed Workers, `not_found_handling: none` requires an empty 404 response. The verifier rejects asset types, redirects, resource hints, positive cache lifetimes, nonzero `Expires` values and reporting endpoints. Workers may omit cache directives on an empty 404. A cache can then choose a heuristic lifetime, so check previously missing paths again after deployment. Development Pages must return the exact verified 404 document, HTML media type and `Cache-Control: no-store`, subject to the [development reporting policy](../PRIVACY.md#network-traffic).

For each protected preview, obtain the exact version URL `PREVIEW` from the candidate record. Independently read the account's Workers subdomain label `PREVIEW_SUBDOMAIN` from the verified account settings. Verify the full `NEW` version ID, release tag and Worker identity through a separate readback. Use those values to pin the expected origin. Never derive the pin or account label from `PREVIEW`.

After verifying the Access policies, run the credentialed check once with command-scoped variables. Keep the three environment variables below unset in the parent shell.

```sh
QRWARDEN_ACCESS_PREVIEW_ORIGIN="https://$(printf '%.8s' "$NEW")-$WORKER.$PREVIEW_SUBDOMAIN.workers.dev" \
CF_ACCESS_CLIENT_ID="$ACCESS_CLIENT_ID" \
CF_ACCESS_CLIENT_SECRET="$ACCESS_CLIENT_SECRET" \
npm run release:verify:live -- \
  --origin "$PREVIEW" \
  --dist "$STAGE/dist" \
  --expected-release "$RELEASE_ID"
```

The credentialed destination must exactly match the pinned bare HTTPS origin, including the version prefix and account hostname. The verifier refuses aliases, trailing slashes, canonical hosts, version overrides and changed origins. It never follows a redirect. If the pin fails, reconcile both records before retrying. Separately verify that an unauthenticated request receives an Access denial. A network error alone cannot establish denial.

## Custom-domain evidence and mandatory detach

Immediately after every custom-domain attachment, capture the one exact domain object and retain its immutable ID:

```sh
DOMAIN_LIST="$EVIDENCE/custom-domain-attached.json"
cloudflare_api --fail-with-body --silent --show-error --get \
  --data-urlencode "hostname=$CANONICAL_DOMAIN" \
  --data-urlencode "service=$WORKER" \
  --output "$DOMAIN_LIST" \
  "https://api.cloudflare.com/client/v4/accounts/$ACCOUNT_ID/workers/domains"

jq -e '.success == true and (.errors | length == 0)' "$DOMAIN_LIST" >/dev/null
DOMAIN_ID="$(jq -er \
  --arg hostname "$CANONICAL_DOMAIN" \
  --arg service "$WORKER" \
  '[.result[] | select(.hostname == $hostname and .service == $service)] |
   select(length == 1) | .[0].id' \
  "$DOMAIN_LIST")"
```

Omission from a Wrangler config is not a detach operation. To abort a first launch or unpublish in an emergency, delete only the captured domain ID, require API success, and prove the exact hostname/service pair is absent:

```sh
cloudflare_api --fail-with-body --silent --show-error \
  --request DELETE \
  --output "$EVIDENCE/custom-domain-detach.json" \
  "https://api.cloudflare.com/client/v4/accounts/$ACCOUNT_ID/workers/domains/$DOMAIN_ID"

jq -e '.success == true and (.errors | length == 0)' \
  "$EVIDENCE/custom-domain-detach.json" >/dev/null

cloudflare_api --fail-with-body --silent --show-error --get \
  --data-urlencode "hostname=$CANONICAL_DOMAIN" \
  --data-urlencode "service=$WORKER" \
  --output "$EVIDENCE/custom-domain-after-detach.json" \
  "https://api.cloudflare.com/client/v4/accounts/$ACCOUNT_ID/workers/domains"

jq -e \
  --arg hostname "$CANONICAL_DOMAIN" \
  --arg service "$WORKER" \
  '.success == true and
   (.errors | length == 0) and
   ([.result[] | select(.hostname == $hostname and .service == $service)] | length == 0)' \
  "$EVIDENCE/custom-domain-after-detach.json" >/dev/null

"$W" triggers deploy -c wrangler.triggers.closed.jsonc --dry-run
"$W" triggers deploy -c wrangler.triggers.closed.jsonc
```

The final trigger commands close preview URLs after the API has removed the domain; they do not perform the detach themselves. Require `workers_dev == false`, previews disabled, and no matching custom domain on the final readback.

## If a release check fails

Stop promotion and publication. Read back the actual domain and deployment state before retrying any operation with an uncertain result.

| Observed state | Recovery |
| --- | --- |
| First launch, canonical domain absent | Keep it detached. Close any enabled previews with `wrangler.triggers.closed.jsonc` and verify the result. |
| First launch, domain attached | Use the [mandatory detach procedure](#custom-domain-evidence-and-mandatory-detach) immediately. Verify absence before closing previews. |
| Repeat release, OLD still alone at 100% | Verify ordinary traffic against OLD's signed bytes. Leave traffic unchanged. |
| Repeat release, NEW in the deployment at any percentage | Follow [repeat-release rollback](#repeat-release-rollback) and verify OLD. |

If state or recovery cannot be verified, escalate to the release operator. Preserve the evidence and revoke temporary access. A failed release remains unpublished, including after a successful rollback.

## First signed beta or rehearsal

The first public launch has no independently verified OLD version. Its rollback is API detachment of the captured canonical-domain ID. A closed bootstrap deployment never counts as OLD.

1. Verify the persistent account-wide Access preview guard and catch-all Block policy. It must have no QRWarden Service Auth policy. Both maintainers must confirm the exact account, the absence of routes and custom domains, and exclusive control over changes throughout this window. If an unexpected service, partial deployment or failed read appears, stop and reconcile it.

2. **Only for an absent Worker**, create it with the closed bootstrap profile. Pinned Wrangler 4.177.0 rejects `versions upload` until an existing Worker has a script. A dry run skips that remote check. [Wrangler deploy](https://developers.cloudflare.com/workers/versions-and-deployments/) immediately assigns 100% to a version, so the initial Worker must have no route, custom domain, workers.dev address or preview access. Use the verified signed assets. Review the dry run and recheck absence immediately before creation. `--strict` alone does not establish absence.

   ```sh
   "$W" deploy -c wrangler.bootstrap.jsonc --assets "$STAGE/dist" --strict --dry-run
   ```

   ```sh
   WRANGLER_OUTPUT_FILE_PATH="$EVIDENCE/bootstrap.jsonl" \
   "$W" deploy -c wrangler.bootstrap.jsonc --assets "$STAGE/dist" --strict \
     --tag "bootstrap-v$VERSION-$COMMIT" \
     --message "Create detached QRWarden service for $COMMIT"
   ```

   Record one `deploy` event and reconcile its version with `deployments status -c wrangler.triggers.closed.jsonc --json`. Read the exact service back from the account and record its immutable Worker tag. A new Worker can have a null `worker_tag` in the creation event. Verify both URLs disabled, no routes or custom domains, and only the expected deployment. If resuming a documented, already-created detached Worker, skip creation and independently recheck its tag and closed state. Never repeat `deploy` after an ambiguous result or use it for a repeat release.

3. Create or recheck the persistent QRWarden-specific `preview_worker` Access application for that exact Worker tag and its catch-all Block policy. Add the short-lived Service Auth policy and token only to this application. Read both guards back before enabling [version URLs](https://developers.cloudflare.com/workers/versions-and-deployments/version-urls/), which otherwise provide public access.

   ```sh
   "$W" triggers deploy -c wrangler.triggers.preview.jsonc --dry-run
   "$W" triggers deploy -c wrangler.triggers.preview.jsonc
   ```

   Require `workers_dev == false`, previews enabled, no routes and no custom domain. If state is uncertain, close previews and stop.

4. Upload one separately tagged NEW version from the same verified signed directory, still without attaching the canonical domain.

   ```sh
   WRANGLER_OUTPUT_FILE_PATH="$EVIDENCE/first-upload.jsonl" \
   "$W" versions upload \
     -c wrangler.preview.jsonc \
     --assets "$STAGE/dist" \
     --strict \
     --tag "release-v$VERSION-$COMMIT" \
     --message "QRWarden v$VERSION commit $COMMIT"
   ```

5. Require exactly one `version-upload` event with the expected `worker_tag`, a new version ID and a protected version URL. Reconcile with `versions list -c wrangler.triggers.preview.jsonc --json` and the unique full release tag. On ambiguous failure inspect existing versions before retrying. Run the [pinned preview check](#live-verification-and-preview-credentials) and verify denial without credentials. Stop before attachment if any check fails.

6. Deploy NEW at 100% while the canonical domain is still detached:

   ```sh
   WRANGLER_OUTPUT_FILE_PATH="$EVIDENCE/first-deployment.jsonl" \
   "$W" versions deploy \
     "$NEW@100%" \
     -c wrangler.triggers.preview.jsonc \
     --message "Prepare first QRWarden beta" \
     --yes
   ```

   Poll `deployments status --json` until exactly NEW at 100% is reported.

7. Attach the canonical domain only after the preview passes:

   ```sh
   "$W" triggers deploy -c wrangler.triggers.release.jsonc --dry-run
   "$W" triggers deploy -c wrangler.triggers.release.jsonc
   ```

   Read back `workers_dev == false`, previews enabled, and exactly one custom domain matching the canonical hostname and `qrwarden`. Capture and validate its immutable domain ID using the procedure above, then wait for DNS and certificate readiness.

8. Verify ordinary canonical traffic against the same signed tree:

   ```sh
   npm run release:verify:live -- \
     --origin "$ORIGIN" \
     --dist "$STAGE/dist" \
     --expected-release "$RELEASE_ID"
   ```

9. Complete fresh-profile, installed-PWA, offline, update, camera, image, no-egress, and physical-device checks. On any failure, [abort the launch](#if-a-release-check-fails).

10. On success, disable previews while retaining production:

    ```sh
    "$W" triggers deploy -c wrangler.triggers.production.jsonc --dry-run
    "$W" triggers deploy -c wrangler.triggers.production.jsonc
    ```

    Verify production again after cleanup. This signed beta can become OLD for the next release; it does not retroactively make its own first launch a stable-v1 rollback drill.

## Repeat release with OLD and NEW

1. Using `wrangler.triggers.production.jsonc`, capture `deployments status --json` and require exactly one OLD version at 100%. Capture `versions view "$OLD" --json` and the custom-domain state with the same asset-free config.
2. Use a separate clean [checkout of OLD](../DEPENDENCIES.md#decoder-provenance) with its own approved commit, keys, artifact contract, manifest digest and release ID for **every** OLD check, including pre-promotion and rollback. Verify and stage that signed release in a separate directory. From that checkout run `release:verify:live` against ordinary production. Stop if live OLD differs from its signed bytes or headers.
3. Read back both persistent Access guards and their Block policies. Attach this release's short-lived Service Auth policy and token only to the QRWarden-specific `preview_worker` application.
4. Enable previews without changing the existing custom domain:

   ```sh
   "$W" triggers deploy -c wrangler.triggers.release.jsonc --dry-run
   "$W" triggers deploy -c wrangler.triggers.release.jsonc
   ```

   Require `workers_dev == false`, previews enabled, and the unchanged canonical custom domain.

5. Upload the exact staged candidate once:

   ```sh
   WRANGLER_OUTPUT_FILE_PATH="$EVIDENCE/upload.jsonl" \
   "$W" versions upload \
     -c wrangler.release.jsonc \
     --assets "$STAGE/dist" \
     --strict \
     --tag "release-v$VERSION-$COMMIT" \
     --message "QRWarden v$VERSION commit $COMMIT"
   ```

6. Extract exactly one NEW version ID and protected preview URL from the machine-readable output. Use `versions list -c wrangler.triggers.release.jsonc --json` for the version readback. Run the [pinned preview check](#live-verification-and-preview-credentials) and verify denial without credentials.
7. Create the explicit zero-percent deployment:

   ```sh
   WRANGLER_OUTPUT_FILE_PATH="$EVIDENCE/split.jsonl" \
   "$W" versions deploy \
     "$OLD@100%" \
     "$NEW@0%" \
     -c wrangler.triggers.release.jsonc \
     --message "Stage QRWarden v$VERSION at zero percent" \
     --yes
   ```

   Poll until Cloudflare reports exactly OLD 100% and NEW 0%. A version override is valid only after NEW appears in the active deployment, and propagation may lag briefly.

8. Verify NEW through the canonical domain and exact version override:

   ```sh
   npm run release:verify:live -- \
     --origin "$ORIGIN" \
     --dist "$STAGE/dist" \
     --expected-release "$RELEASE_ID" \
     --worker-name "$WORKER" \
     --version-id "$NEW"
   ```

   The verifier's exact release marker and body checks detect a malformed or unavailable override that silently falls back to OLD.

9. Immediately before promotion, reverify that ordinary traffic still matches OLD. Then promote NEW:

   ```sh
   WRANGLER_OUTPUT_FILE_PATH="$EVIDENCE/promotion.jsonl" \
   "$W" versions deploy \
     "$NEW@100%" \
     -c wrangler.triggers.release.jsonc \
     --message "Promote QRWarden v$VERSION" \
     --yes
   ```

10. Poll until exactly NEW at 100% is active. Run `release:verify:live` without an override, followed by the complete fresh-profile, installed/offline, update, permission, lifecycle, physical-device, and no-egress gates.

## Independent production monitoring

On a machine independent of the deployment account, keep a read-only
checkout of the approved commit, its reviewed canonical hostname and the
verified extracted `dist`. Pin the release ID and SHA-256 of the signed
`dist-files.sha256` file from the separately retained approval record.
Do not derive either pin from the site being monitored. Recheck the local
copy against those pins before every run. Set `RELEASE_ID` as in the
deployment steps above and `TESTED_DIST_MANIFEST_SHA256` to the approved
64-character lowercase digest.

```sh
npm run release:check-production -- \
  --dist "$STAGE/dist" \
  --expected-release "$RELEASE_ID" \
  --manifest-sha256 "$TESTED_DIST_MANIFEST_SHA256"
```

This one-shot command checks the local snapshot before networking and
compares the public files, headers, redirects and missing paths with that
same snapshot. It uses ordinary traffic with a five-second timeout per
request. It never reads Access credentials or selects a preview version.
It cannot check every edge, installed copy or browser session.

Before launch, configure an external monitor to run it every five minutes
with a four-minute job limit. Alert the on-call maintainer and backup on
failure or ten minutes without a completed check. Store the UTC time,
approved release, failing step and route, without bodies or credentials.
Exercise a wrong release ID, a changed local file, a modified response
on an isolated fixture and a missed run. Verify both recipients receive
the alert and the next clean check. Retain the prior pins through rollback.
Coordinate a pin change with a confirmed promotion and check both sides of
the change. A green Pages readback cannot satisfy this independent check.

## Urgent updates

Treat a confirmed difference in a file or required header, a privacy
failure, a wrong destination or an unauthorized deployment as a release
incident. Freeze promotion, preserve the evidence and independently
recheck the expected release and ordinary route from a clean client.
Investigate missing or delayed probes immediately. Never adopt a changed
digest from an alert or roll back automatically on a single network failure.

- If continuing to serve the build poses immediate harm, follow the
  [repeat-release rollback](#repeat-release-rollback) to a verified safe
  OLD. With no known safe baseline, use the captured domain ID and the
  emergency unpublish procedure. Check the resulting public state.
- Publish a dated **Important update** in [GitHub Security Advisories](https://github.com/iAnonymous3000/qrwarden/security/advisories) and link it from the [release notes](https://github.com/iAnonymous3000/qrwarden/releases) when a fix exists. Before launch, establish and publish a separate status page under independent administration with its own authenticated recovery path. Record its exact URL in the public security policy and rehearse an outage of either provider. Two GitHub pages share one trust boundary. If GitHub is suspect, warn through the independent page first.
- Give the affected versions, last known good revision if any, UTC time of the next update and safe recovery steps. Omit private reports and unpatched technical details. Ask users to stop scanning,
  close every QRWarden tab and installed window, and wait for clearance.
  Closing can discard a review. Never ask users to send a scan for diagnosis.
- A server rollback cannot recall a service worker. Deliver a reviewed
  corrective version under the same origin and scope. Use the ordinary
  update protocol even for an emergency. Never force activation on a busy
  tab or treat a timeout as readiness. Once cleared, have users reopen
  online, verify the expected revision in **About** against the independent
  announcement and wait for **Ready offline**. If compromise is suspected,
  use a clean browser profile and independently authenticated distribution.
- If an unrelated high-severity advisory or stale data blocks the fix, keep the build blocked. In parallel, one maintainer coordinates containment and notices while the other prepares the smallest reviewed dependency repair or data refresh. Verify provenance, retain evidence of the original failure and rerun the whole pipeline on the combined revision. If a safe passing build is unavailable, keep serving a verified safe earlier version or keep service withdrawn. Never weaken a gate or advertise an unverified fix.
- Practice the blocked path in isolation with a synthetic failing audit and an expired data snapshot. Confirm the release stops, the status page remains reachable and both responders get the test warning. Require a fresh, complete passing candidate before issuing clearance. Check the external alarm by stopping its test heartbeat and record the restoration.
- Rehearse a tab that never acknowledges the update. Verify its review
  remains intact after deferral, then close all copies, reopen online,
  check the corrected version and cold-launch offline. Record elapsed
  time, observation points, affected builds and outstanding installed copies.

## Repeat-release rollback

Before or after promotion, restore the independently verified OLD version deterministically with `versions deploy`; do not use an interactive rollback shortcut:

```sh
"$W" versions deploy \
  "$OLD@100%" \
  -c wrangler.triggers.release.jsonc \
  --message "Rollback QRWarden v$VERSION" \
  --yes
```

Poll until OLD alone serves 100% of traffic. Repeat the [OLD verification](#repeat-release-with-old-and-new) using the separate OLD checkout and signed dist. If NEW's service worker reached any client, prepare a separate corrective release through the full review process. Continue to cleanup only.

## Cleanup and final publication

Clean up every release window, including an aborted launch or rollback.

1. When retaining an attached domain, apply `wrangler.triggers.production.jsonc` to disable previews. An aborted first launch must stay detached. Use only the closed profile after confirming domain absence.
2. Read back workers.dev, preview, deployment and custom-domain state. Confirm the preview no longer serves candidate bytes. If the domain remains attached, verify its live responses against the signed release it should now serve, including the reporting-header checks.
3. Remove only the release-window Service Auth policy from the QRWarden-specific application, then revoke its ephemeral service token. Unset the Cloudflare and Access token environment variables and remove the `cloudflare_api` shell function. Keep both persistent Access applications and both catch-all Block policies in place, and read them back after cleanup.
4. Preserve version, deployment, domain, Access, Wrangler machine-output, live-verification, DNSSEC, TLS, and cleanup evidence outside the public repository. Do not retain secrets.
5. For a live domain, arm the [independent monitor](#independent-production-monitoring) for the active release. Exercise its failure and recovery path before closing the change.

**Stop here after any abort or rollback.** Publish the immutable GitHub release and tag only when NEW alone serves 100% of ordinary production traffic, the complete release checks passed and cleanup was verified. Never replace an existing release, asset, signature, or tag.
