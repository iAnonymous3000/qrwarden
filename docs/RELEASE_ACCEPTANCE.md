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
   scan. Distinguish picker, startup and rendering time from the five-second
   decoder deadline. Report failures even when a smaller crop succeeds.

## Independent checks

For each applicable row record **pass**, **fail** or **unverified**, the
exact environment, observed behavior, evidence location and reviewer.

| Area | Exercise and expected result |
| --- | --- |
| Installation and offline use | Test the tab and each installed mode separately. After **Ready offline**, close the app, enable airplane mode and cold-launch. Scan by camera and image. Interrupt installation, evict storage and remove a required cached file. Confirm an accurate recovery message and a working online retry. |
| Camera | Allow, deny, revoke and restore permission. Switch cameras, rotate, zoom, toggle the light, lock and resume. Interrupt playback and resize repeatedly. A frozen preview must stop without accepting a stale match. Check retry, fresh recognition and camera indicator shutdown. Repeat the 20-minute run and 100 scans on hardware under normal and low-memory conditions. |
| Selection and action | Use two codes with the same host and different paths, queries and fragments. Check map, list, keyboard and touch choices. Match the original number, location, review and full confirmation to the actual destination. Cancel, repeat taps and return from the opened tab without exposing another result. |
| Accessibility | Check keyboard-only navigation and focus after recovery, VoiceOver on Apple platforms, TalkBack on Android and a desktop screen reader. Try zoom, narrow reflow, text spacing, light and dark themes, forced colors and reduced motion. Check announcements, masked fields and cancellation. |
| Privacy | Independently observe browser, OS resolver and network traffic. First verify that the observer detects a controlled lookup. Inspect synthetic codes through confirmation without opening them. No destination connection or lookup should occur. Check for intermediate live links, clipboard changes and persistent scan data. Record any observer blind spots. |
| Updates | Delay first claim past 30 seconds during a scan. Check that a matching release preserves work through verification. A mismatched decoder must receive no scan input. Keep a selection, camera or review open in another tab during an interrupted update. Verify deferral, accurate readiness, eventual activation and cold offline recovery. |
| Deployment and recovery | Compare both rebuilt sets, signed files, downloaded draft, preview and live responses with the approved manifest. Exercise the documented failure path, worker recovery and watchdog under operator supervision. Record the exact deployment IDs, timings and verified recovery state. |

Before signing, independently review the code and confirm domain clearance,
operator notice, private contacts, DNS, key custody, effective repository
rules and host permissions. Record the second verifier’s own checks before
upload and after draft download. The first signed deployment can be a beta
or rehearsal only. Stable release requires the [rollback and watchdog
exercises](DEPLOY_CLOUDFLARE.md) against an earlier verified signed version.
