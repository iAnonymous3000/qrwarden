# Release acceptance

Use one record per candidate and per physical device or browser build. Start
with the [browser matrix](../release/browser-matrix.json) and
[signing procedure](../SIGNING.md). A skipped test or an emulator run leaves
the corresponding physical check open. Use synthetic codes, a controlled
destination and fresh profiles. Keep logs private and remove scan contents,
camera frames, personal identifiers and authentication data.

## Identify the build

Record the full commit, version, successful main push CI run and attempt,
SHA-256 of the dist-files manifest, Git source archive and approved archive
manifest, release run and first attempt, approver, and both replicas’ attestation
evidence. Keep the approval record outside the signed assets. Check the release ID in **About**, the
response header and the downloaded candidate. Record the device, OS build,
browser build, installation channel, display mode, service-worker scope and
controller, and reviewer. Retest affected checks after any change of bytes.
Under **About → Source code and licenses**, check that the selectable
GitHub text ends in `/tree/<full commit>` and makes no automatic request.
An unpinned development build shows the repository without a revision.
Open **Licenses and notices** offline and compare the local text with the
candidate's `notices.txt`.

## Retain release evidence

The final job produces `release-evidence-<release-run-id>-1` containing
`release-evidence.json`. It records the full revision, version, exact CI and
release attempts, run URLs and SHA-256 of all seven unsigned files. The JSON
stays outside both the unsigned set and the eleven signed files. Its checksum
appears in the successful final job summary. The record alone cannot prove
GitHub approval, a signature, a test outcome or deployment.

Before signing and before the seven-day candidate and attestation artifacts
expire, each maintainer must independently do the following.

1. Confirm the **whole** dispatch succeeded. Obtain the release version,
   commit, release and CI run IDs and attempts, Git source digest, tested dist
   manifest digest, approved archive manifest digest and evidence digest
   directly from the workflow and final job summaries. Check the separate
   environment approval. Never take the expected values from downloads.
2. Save the summary, approved seven-file directory, separate JSON, both
   replicas’ provenance and CycloneDX bundles, and sanitized CI and device
   observations in independent, access-controlled, write-once storage.
   Retain these with the release history, including earlier rollback targets.
   GitHub artifacts and job summaries can expire or be removed.
3. Check the JSON checksum against the summary. In a trusted checkout of the
   exact commit, use the pinned Node runtime to repeat the comparison offline.
   Set the variables from step 1. Use `run-id/attempt` for both run references
   and a fresh output path outside the seven-file directory.

```sh
node scripts/release/release-evidence.mjs \
  --directory "$UNSIGNED_DIRECTORY" \
  --version "$RELEASE_VERSION" --commit "$RELEASE_COMMIT" \
  --release-run "$RELEASE_RUN" --ci-run "$CI_RUN" \
  --source-digest "$GIT_SOURCE_SHA256" \
  --tested-digest "$TESTED_DIST_MANIFEST_SHA256" \
  --screened-digest "$APPROVED_ARCHIVE_SHA256" \
  --output "$REPEATED_RECORD"
cmp "$RETAINED_RECORD" "$REPEATED_RECORD"
```

Stop on any mismatch or missing evidence. Complete the separate
[signing checks](../SIGNING.md#check-the-unsigned-candidate-before-signing).
Keep this private log alongside the unchanged JSON. Use one row per attempt,
including failed, cancelled or superseded runs. Keep failed records even
when no final JSON exists. A fresh dispatch needs a fresh approval.

| Field | Record |
|---|---|
| Candidate | Version, commit, UTC date, exact run URLs and attempts, approved and evidence checksums |
| Results | Passed, failed, skipped and retried counts by suite, device coverage, first camera starts, stalls, recoveries and exhausted starts |
| Exceptions | Failed step, sanitized reason, disposition, replacement run and unresolved limits |
| Independent checks | Environment approval reference, both maintainers’ separate signoffs, manifest digest and record from the rebuild outside GitHub, offline comparison results, bundle checks and draft download checks |
| Retention | Location of both independent copies and date each was read back |

Use role and approval references. Exclude personal identifiers, scan data,
screenshots, credentials and key material. Keep each attempt separate.

### Public verification summary

Before publication, put a sanitized summary in the GitHub release notes.
Keep the seven unsigned files and eleven ordinary signed files unchanged.
Include the following evidence so someone else can repeat the comparison
after workflow logs expire.

- Give the full commit, version, UTC date and links to the CI and release
  runs with attempt numbers. Include the reviewed JSON and its SHA-256 as
  text in the notes. Check the pasted JSON against the retained record.
- For every suite list passed, failed, skipped and retried counts. Include
  camera first starts, stalls, successful recoveries and exhausted starts
  by platform. Separate simulated checks from physical device results.
- Summarize failures, replaced attempts, unverified cases and known limits.
  State which checks an independent reviewer repeated and the result.
  Never include private logs, device identifiers or provider credentials.
- Have a different verifier reconstruct the listed hashes from the retained
  downloads and source using only the public instructions. Check signatures
  against independently trusted keys. Resolve any disagreement before publication.

## Automated checks

From the clean commit, use the [validation ladder](../CONTRIBUTING.md#validation-ladder).
Run endurance separately from browser tests and builds, which all replace `dist`.

```sh
export QRWARDEN_COMMIT="$(git rev-parse HEAD)"
npm run test:endurance
```

The Chromium test takes the app offline after installation. It measures
20 minutes between real decoder replies on a synthetic camera stream,
rejects gaps over ten seconds, displays a code, checks recognition and
track shutdown, then alternates 100 actionable and blocked image results.
It checks for stale reports, nonlocal requests, page errors and workers
that fail to close. Record the final `finished` sample and review the
numeric series in `.cache/qrwarden/endurance-results/<run>-full/`. Compare
`camera-stopped` and `finished` after garbage collection at idle. Other
samples include transient allocations. The image loop supplies a synthetic
file list directly to the input so the driver cannot retain old elements.
It does not exercise the native picker. Page heap and DOM samples exclude
the full browser process and OS memory.
`QRWARDEN_ACCEPTANCE_SMOKE=1 npm run test:endurance` only diagnoses the harness.

Run the [photo benchmark](../tests/acceptance/photos.md) separately against
that candidate's existing `dist`.

```sh
node_modules/.bin/playwright test --config tests/acceptance/photos.config.ts
```

Keep each engine's measurements of both passes, rejection before bitmap
allocation and subsequent recovery. The synthetic JPEGs run in desktop
browsers. Sampled process-tree RSS can miss peaks or count shared pages
twice. Record unavailable samples as unknown. Neither this benchmark nor
the synthetic camera stream establishes performance on a phone.

### Resolve accessibility evidence

Collect each `axe-*.json` file in the browser evidence artifacts by run, shard, project and attempt. Each file names the screen and every incomplete rule, impact and affected node in order. A location uses only element positions in the test document. A null location requires reproducing the view. The scans retain no HTML, attribute values, axe messages or page text in these files. Preserve the distinction between an empty list and missing evidence.

Repeat each flagged state on the candidate and record a decision, measurement or manual test, reviewer and any required fix for every item. Check actual foreground and background colors for SVG markers and overlays. Confirm that the camera preview has no audio. Retain results before artifact expiry. Unresolved findings, missing states and untested assistive technologies remain open even if CI passes.

## People and device behavior

Run the [moderated comprehension study](COMPREHENSION_STUDY.md) before signing. Freeze the protocol, sample and scoring thresholds before recruitment. Keep aggregate counts per case, the final first-site definition score and any stop condition with the candidate record. Repeating the scans automatically cannot establish comprehension.

Check the following on each supported physical device in a tab and as an installed app, including VoiceOver and TalkBack where applicable.

- Use Android system Back and browser Back, and iOS navigation gestures where available, from a result, the chooser, confirmation and help. Record whether they dismiss, navigate away, hide or close the app. Verify the on-screen exit is reachable. Returning must never open a destination, restore an approval or reveal a private field. The app adds no per-scan history entries. Treat an accidental loss of a review as a usability finding.
- Return after hiding a finished result with a field revealed. Interrupt a release query and a reader check separately on a controlled fixture. Verify that an inconclusive check preserves the masked result with actions disabled, retry restores only a verified review, and **Clear result** releases the tab for update. Verify a positive identity mismatch discards the work even when another worker is silent. Background the chooser and verify its explanation on return. Selecting one code must discard the rest.
- Force an incomplete second image check and a conflicting read. A detected code must remain unconfirmed without exposing content. Check the crop instruction, retry a clear example and check the result. Repeat a legacy submission against a new-origin controlled fixture. Expect a local 410 without file handling or a network POST.

## Physical photo checks

1. On iPhone, test Safari and Brave tabs and the Home Screen app separately.
   Repeat applicable steps on iPad and Android. Use the native chooser
   from home and recovery. Try Photos and Files, cancel, return from the
   background and choose the same image twice. Each completed selection
   should produce one outcome. Check offline with locally available files.
2. Try a screenshot, a newly photographed synthetic code, and a HEIC
   original where offered. Record whether the picker filters, converts
   or passes the file through. Use the returned type and dimensions when
   known. An unconverted HEIC should be refused with export guidance.
3. Use [known JPEGs](../tests/corpus/encoding.md) unchanged through Files.
   Verify left and right choices on the rotated 12 MP pair, rejection of
   the 24 MP image and recovery on the 16 MP image with orientation zero.
   Check that image reviews warn of possible missed codes. Try a crop
   with a clear border after a miss.
4. Repeat cold and warm under ordinary use and memory pressure. Record
   request counts, time from selection to result, timeouts, tab reloads,
   termination, available OS memory measurements and the next successful
   scan. Record picker, worker startup and rendering time separately.
   A file has 5 seconds for its initial read. After a first detection,
   the second pass can get up to 5 seconds, with 8 seconds total. Verify
   both late success within that budget and a forced timeout showing no
   partial result. Report failures even when a smaller crop succeeds.
5. Before increasing the pixel limit, measure actual default photos on a
   recent and an older iPhone and two Android devices, including one with
   limited memory. Record the dimensions and type delivered to the app.
   A 24 MP source can be converted by the picker. Verify the current
   rejection and retry path, then measure any proposed higher limit on an
   isolated build. A small output raster does not bound peak decode memory.

## Physical camera starts

Run at least 50 cold starts on each physical iPhone, iPad and Mac Safari
configuration under test, covering the current and previous supported
versions. Repeat on the Android matrix. Record device class, browser,
OS, mode and permission state. Start from a closed app and fresh stream.
Check for actual motion before presenting a synthetic code. Count starts,
first-preview stalls, manual Resume attempts, recovered scans and exhausted
starts separately. Preserve the first failure even after recovery.

Try two codes, including a damaged neighbor. Confirm that a single result
warns of possible missed codes and carries the approximate frame position
through confirmation. Verify that a frozen preview never supplies a new
result. Investigate unexplained failures before signing. The [serial
comparison](../CONTRIBUTING.md) measures a simulated stream separately.

## Independent checks

For each applicable row record **pass**, **fail** or **unverified**, the
exact environment, observed behavior, evidence location and reviewer.

| Area | Exercise and expected result |
| --- | --- |
| Installation and offline use | Test the tab and each installed mode separately. After **Ready offline**, close the app, enable airplane mode and cold-launch. Scan by camera and image. Interrupt installation, evict storage and remove a required cached file. Confirm an accurate recovery message and a working online retry. |
| Legacy Android sharing | Use only a synthetic file on an isolated Android device with an older install that still appears in the Share menu. Record the OS, browser and install version. With the updated worker in control, verify interception and no POST at the host, no decode before approval, working Discard, and a fresh share that decodes after consent. Test offline as well. Check that fresh installs no longer register the target. Report a missing legacy installation as unverified. |
| Camera | Allow, deny, revoke and restore permission. Switch cameras, rotate, zoom, toggle the light, lock and resume. Interrupt playback and resize repeatedly. A frozen preview must stop without accepting a stale match. Check retry, fresh recognition and camera indicator shutdown. Repeat the 20-minute run and 100 scans on hardware under normal and low-memory conditions. |
| Selection and action | Use two codes with the same host and different paths, queries and fragments. Check map, list, keyboard and touch choices. Match the original number, location, review and full confirmation to the actual destination. Cancel, repeat taps and return from the opened tab without exposing another result. |
| Accessibility | Check keyboard-only navigation and focus after recovery, VoiceOver on Apple platforms, TalkBack on Android and a desktop screen reader. Try zoom, narrow reflow, text spacing, light and dark themes, forced colors and reduced motion. Check announcements, masked fields and cancellation. |
| Privacy | Independently observe browser, OS resolver and network traffic. First verify that the observer detects a controlled lookup. Inspect synthetic codes through confirmation without opening them. No destination connection or lookup should occur. Check for intermediate live links, clipboard changes and persistent scan data. Record any observer blind spots. |
| Updates | Delay first claim past 30 seconds during a scan. Check that a matching release preserves work through verification. A mismatched decoder must receive no scan input. Keep a selection, camera or review open in another tab during an interrupted update. Verify deferral, accurate readiness, eventual activation and cold offline recovery. |
| Incident response | Verify account protections, recovery custody and the independent status channel. Rehearse lost signing media, an urgent fix with an unrelated high-severity advisory, expired data, and alerts for a missed scheduled readback. Record both recipients and test the recovery notice. |
| Deployment and recovery | Compare both rebuilt sets, signed files, downloaded draft, preview and live responses with the approved manifest. Exercise the documented failure path, worker recovery and watchdog under operator supervision. Record the exact deployment IDs, timings and verified recovery state. |
| Native reader | Run the [Linux source comparison](../DEPENDENCIES.md#rebuild-the-reader-from-source) on the candidate. Match the output to the WebAssembly hash in the inventory, the installed reader and the extracted distribution. Retain the revisions, tool versions, run URL and digest. |

Before signing, independently review the code and confirm domain clearance,
operator notice, private contacts, DNS, key custody, effective repository
rules and host permissions. Record the second verifier’s own checks before
upload and after draft download. The first signed deployment can be a beta
or rehearsal only. Before stable release, retain independent security
and licensing reviews covering the exact distributed files, the compiled
reader and its native inputs, data, notices and corresponding source.
Stable release requires the [rollback and watchdog
exercises](DEPLOY_CLOUDFLARE.md) against an earlier verified signed version.
