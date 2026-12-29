# Changelog

All notable changes to QRWarden are documented here. Release headings use exact semantic versions and must agree with `package.json`, the tag, release marker, and signed artifacts.

## [0.1.0] - Unreleased

### Added

- Shared publishing hosts now explain who may supply a page. Likely addresses without a protocol can show their host and shortener context while staying private and inspection-only. Unfamiliar links offer a way to check independently.
- Finished reviews can recover from inconclusive checks with sensitive fields masked and actions locked. Cleared choices and unconfirmed image detections have separate explanations.
- Browser evidence now retains inconclusive accessibility checks by screen. The release checklist includes a moderated comprehension study and testing of interrupted reviews on real devices.
- The signing ceremony requires an independently rebuilt distribution digest from outside GitHub. Hosted release checks enforce the required review rule. The security contact has an expiry warning and release gate.
- Pages readback reports release markers and rechecks an isolated stale marker once after a push. An external check detects missed schedules. The unsigned origin keeps its own noindex header. The legacy share reader is disabled on new public origins.

- About now gives the source revision and an offline file containing the application license, runtime licenses, reader notices and analyzer data terms. Self-hosted development builds with no revision say so.
- Weekly and on-demand comparisons each run 200 WebKit scanner starts alongside 400 player controls with one worker, then repeat with two workers. They count initial stalls separately from recovery and refuse incomplete trials or retries. Physical-device checks remain separate.
- The unsigned build identifies itself on the scanner and in About. Builds with a development revision or incomplete signing or DNS identity ask search engines to skip indexing. The installation guide covers a future move to a new hostname.
- Release verification binds the Git signature to a reviewed maintainer key. The inventory now records the compiled reader and its native inputs. The workflow emits a separate record of both runs and the seven file hashes. A read-only production command checks a verified distribution against the public service.
- The release workflow checks a recorded independent approval and rejects reruns. It compares both source archives with the approved Git tree and isolates the jobs that attest the files. The unsigned set and signed downloads require the independently retained archive manifest digest. New operator checks cover repository settings and separately verified key changes.

- The development deployment check compares public files and headers with the browser-tested build after successful push CI and every six hours. It also checks permanent HTML redirects and missing resources.
- The offline classifier now includes the pinned IANA special-use domain registry, separate private-use treatment for `.internal`, and dated review records for shortener domains.
- Browser checks now cover same-host selection through actual navigation, a calibrated Chromium resolver observation, dark and enlarged interfaces, and camera recovery. An opt-in offline endurance run records decoder activity for 20 minutes and checks 100 sequential image scans.

- A local release status command reports all pending checks in one run. Release preparation previews the files derived from the approved domain, public roster, public key and date. Each decision can be supplied separately.

- Repository and exact-pinned toolchain, with privacy, threat-model, release, signing, manifest, and machine-readable release contracts.
- Reader upgrade to zxing-wasm 3.1.9 for improved decoding at steep angles. The app still reads the same five formats locally.
- Disposable same-origin decoder worker with pinned ZXing WASM, bounded image parsing/rasterization, ECI handling, QR-only limits, and multi-code selection data.
- Pure offline analyzer with inert display fields, explicit action policies, URL/host/IDN/control-character signals, and machine-readable data-provenance status.
- Camera lifecycle, exact two-frame matching, local image intake, stale-work invalidation, and report-lifetime controls.
- The review interface preserves sensitive-value controls and trusted clipboard writes. Every eligible link now shows the full destination and offers Cancel before a separate Open action, including single-code results with no warnings.
- Integrity-checked precache generation, install-time cache validation, coordinated update state, strict deployment headers, and a closed production artifact set.
- Unit and browser suites covering analyzer behavior, decoder core/header checks, state lifetimes, camera matching, production response contracts, offline startup, and real QR review flows.
- TypeScript 6.0.3 with peer dependency checks enabled.
- A numbered map and accessible position labels for multi-code choices. The chooser omits the photo and scannable symbols, which can expose credentials even in a screenshot.
- Exact update-idle accounting and best-effort post-activation notification.
- Hash-pinned complete PSL, IANA, and Unicode 17 generation with non-mutating drift checks, official normalization/IDNA conformance corpora, and UTS 39 security-profile coverage.
- Exact-purl license overrides for published packages without eligible root texts, optional-platform lockfile validation, and Unicode License v3 inclusion in deterministic release reports.
- SHA-pinned CI and a protected, dual-build unsigned-candidate workflow with normalized artifact generators, CycloneDX/license contracts, attestations, and bytewise final comparison.
- Expanded image-header/intake, camera lifecycle, report/work/clipboard, copy-contract, adversarial corpus, Trusted Types, mutation, no-egress, permissions, and release-contract tests.
- Cloudflare release operations runbook with rendered upload/trigger Wrangler configs, live byte/header verification, and rollback contracts.
- Dark-first adaptive appearance with an accessible persistent light/dark control and matching browser, PWA, and privacy metadata.
- Dedicated Pixel, narrow-Android, 280px-reflow, and iPhone browser projects covering touch targets, responsive review flows, dialogs, multi-code selection, and short-landscape camera use.
- Micro QR, rMQR, Data Matrix, and Aztec decoding behind per-symbology canonical-verification profiles with reader-verified identifiers, version allowlists, and generated corpus fixtures.
- A pinned link-shortener signal that flags redirect services as hidden destinations, with corpus and analyzer coverage.
- The installation manifest no longer registers for system file shares. The current worker rejects known foreign origins on the old route. The receiving page asks before decoding an admitted image. Select the image in QRWarden to avoid a possible upload when no worker is available.
- Paste-from-clipboard image intake on the home view, haptic acknowledgment on camera detections, and a user-initiated plain-text report copy that always excludes sensitive values.
- An offline signal glossary view plus per-signal "What this means" explainers, exhaustively typed against the analyzer signal codes.
- English interface copy and parameterized messages are covered by a source and rendered text contract.
- Brave-on-iOS camera guidance driven by the injected `navigator.brave` marker, and a browser regression suite for Brave-style instrumentation, missing service workers, and denied registrations.
- A static no-JavaScript explanation on the application page, a documented browser-support statement, an RFC 9116 `security.txt` served from the closed artifact set, and contributor onboarding docs (contributing guide, code of conduct, support routes, issue contact links).
- Type-aware linting covers application and worker sources. The test suites have separate TypeScript compiler projects and syntax linting.
- CI now uploads Playwright traces, screenshots, and videos for failed browser runs so cross-engine failures are diagnosable from the workflow artifacts.

- A browser test decodes a link to a local test server. The server receives no request during inspection or confirmation. After an explicit Open in a fresh test context, the server observes no referrer or cookie and the new page has no opener.
- Browser coverage for the recovery views, which had none: a photograph containing no symbol, an image past the size ceiling, a truncated image, and a drop carrying several images. Each asserts the view renders, moves keyboard focus to its heading, and offers a working way forward.
- An axe-core accessibility baseline over the home, review, confirmation-dialog, recovery, and privacy states, asserting no WCAG 2.1 A/AA violations. The helper also asserts a non-empty pass list, so a scan blocked by the production Content Security Policy cannot masquerade as a clean result.
- A service-worker redeploy regression matrix that builds a genuine sibling deployment and swaps the served bytes under it, covering consecutive same-release deployments, a tab opened after a sibling installs, an offline cold render, a failed sibling install, and activation pruning the superseded build's entries. Every case fails against the unfixed worker.
- Activation-time precache pruning now defers while a sibling deployment is installing, so it cannot delete entries that install is still writing and fail it for no reason. It follows the same registration guard `cleanupStaleCaches` already uses; skipping is safe because foreign entries are unservable rather than stale-but-live.
- A signed-set verifier (`npm run release:verify-signed-set`). The signing ceremony previously required a person to hand-check every filename, commit, digest, trusted comment, public key, signature, and set member, twice per release. The verifier now checks set membership in both directions, that every required artifact is present, and per signature the untrusted comment, the trusted comment's version, commit and filename, that its digest equals the artifact's actual SHA-256, and the Minisign signature itself. It fails closed when `minisign` is absent rather than passing on structural checks alone. It does not replace the independent second verifier.
- Automated release-attestation readback that fails closed unless both SLSA provenance and CycloneDX have at least two distinct matching bundles for the exact seven-file candidate, its SHA-256 digests, repository, commit, protected workflow, source ref, and hosted-runner policy.
- CI blocks high and critical advisories in both the shipped tree and the full development tree. Dependabot proposes changes for review. CODEOWNERS identifies reviewers for sensitive paths.

### Changed

- Camera results include a missed-code warning and an approximate position for a single detection. Privacy and About ask before discarding an unfinished scan or choice. Both inputs explain when a version check is blocking them.
- Standard Easy Connect key shapes and older contact cards get more accurate labels. Tentative phone, map, contact and authenticator labels preserve masking and never trigger an action.
- A second image pass can extend a timely first detection to eight seconds total. Timeouts and conflicting readings still require a fresh scan. The 16,777,216-pixel limit stays in place pending physical memory measurements.

- Release approval requires the current protected main push, the exact successful browser-tested manifest and separate provenance and SBOM evidence from each replica. Ordinary signed sets use a pinned Minisign executable and exactly seven artifacts plus four signatures.
- Simplified the Preact transform, precache generation and license inventory. Unicode 17 mark ranges are compacted without changing membership.

- Upgraded Wrangler, ESLint and axe-core. CycloneDX now uses explicit JSON validators. Removing the unused XML tools eliminates a native installation step. The shipped dependency graph is unchanged.
- Updated the development toolchain to Vite 8.4.6, Vitest 5.1.2, typescript-eslint 8.77.0 and spdx-license-ids 3.0.24. CI now pins setup-node 7.2.0, upload-artifact 7.0.2 and download-artifact 8.0.2 by commit.
- Third-party actions are now checked against a reviewed allowlist rather than only for commit-SHA shape, so a correctly pinned but unreviewed or foreign action is rejected. `actions/setup-node` joined the allowlist and the two divergent `actions/upload-artifact` pins were reconciled.
- CI now asserts the pinned npm runtime in every job, and its own topology is validated, so removing the browser suite, the reproducibility check, or the advisory gate fails the release validator instead of passing silently.
- CI browser evidence now runs in the exact digest-pinned Playwright v1.66.1 Noble `linux/amd64` image and validates its installed revisions before testing; local browser downloads remain supported, and neither path adds browser executables to release artifacts.
- CI no longer cancels in-progress runs for pushes to `main`, which could leave the exact commit a release is cut from with no completed result.
- The privacy policy explains when the browser may contact the destination or hand a link to another app. QRWarden uses a no-referrer, no-opener navigation after confirmation.
- Self-hosting documents `QRWARDEN_COMMIT` as a required per-deployment build input rather than an optional one, because a repeated release id defers the update for already-installed clients.
- The stable-v1 gate no longer lists name and domain clearance, which blocks the first signed release instead, and records that rollback drills require a retained earlier signed artifact.
- Positioned the repository honestly as pre-release pre-action QR inspection source, with signed public-release gates kept fail closed until operator, domain, signing, deployment, and live-verification facts are configured.
- Every structured payload report now preserves the exact decoded QR content as masked, collapsed, inert evidence when its parsed summary is selective.
- Mobile camera previews show the complete decoded frame instead of a visually cropped region, respect display cutouts and dynamic viewport height, and reset new workflows to the top of the view.
- Result and recovery language now distinguishes evidence, review cues, and genuine failures; reviewed URL destinations show their scheme, host, and explicit port consistently.
- View changes hand keyboard focus to the new heading, system appearance can be restored after an override, and technical release data stays available without dominating the About page.
- Scan actions remain visible on short phones, use recognizable high-contrast-safe icons, and provide hover and pressed feedback on pointer devices.
- Camera-permission recovery now gives an actionable iPhone and iPad settings path and offers image selection directly from camera failure cards.
- Camera and service-worker startup waits are bounded; camera failures can be retried directly, while unverifiable controlled releases stop with an explicit reload action instead of polling forever.
- Field actions preserve acronym casing (QR, SSID), decoded-content expanders label their open state as Hide instead of Show, and the signal glossary links directly back to About.
- The release guide separates automated checks from manual assembly, review, signing and deployment. Rotation and recovery require their own verified companion files and independent exercises.
- The inspection result is laid out as a decision rather than a report. The action cluster moved directly beneath the signals that justify it, which brings the primary control from roughly 2100px down a 2700px document to about 750px; above 1024px the status and destination hold a sticky rail while the evidence scrolls beside them, and below it both groups stack in the same order. The reviewed address renders as its validated parts so the origin leads and the redaction placeholders recede, review-level signals sort first, and decoded values, the confirmation URL, and the release identifiers are set in the platform monospace face. Signals are marked with a rule instead of a filled panel, so a report that declines to give a verdict no longer presents as a stack of alarms, and the app-health strip gives up the colour it shared with payload evidence and is hidden away from the home view, where nothing acts on it.
- Vite 8.2.1 and Wrangler 4.123.0 replace 8.1.4 and 4.111.0, clearing one high and two moderate advisories in build-only transitive packages (`sharp`, `undici`, `postcss`). `sharp` no longer declares an install script at this version, so it leaves the reviewed `allowScripts` allowlist entirely and the lifecycle-script surface drops from four packages to three. No runtime dependency changed; `npm audit --omit=dev` reported no vulnerabilities before or after.

### Fixed

- Preserve the embedded-address notice when a site cannot be named reliably. Ordinary UTF-8 serialization of visible multilingual text after the host no longer counts as a material rewrite. Hidden characters still need review.
- Accept reserved WebP extended-header bits after structural checks. Read renamed JPEG, PNG and WebP images according to their contents. Keep rejecting ambiguous rotation, extra data after a PNG or WebP and unsupported media types.
- Avoid stale consent after leaving a dialog, distinguish reader startup failures from image timeouts, and reject browser-blocked test ports before starting a local server.

- Disputed Shift JIS characters remain inspect-only even with an explicit ECI 20 marker. The image checks reject late PNG and duplicate declared WebP orientation metadata. Repeated private fields now have distinct reveal and copy labels.

- Mixed byte and Kanji QR text now requires an unambiguous whole reading. Uncertain destinations stay locked. URL explanations account for browser normalization and hidden characters. Legacy and standard SMS forms and quoted contact parameters retain their distinct meanings.
- The review masks more personal details, limits exported context and explains possible missed neighbors on photo results. Image limits appear before selection. Verified upright JPEGs with orientation zero are accepted.
- A decoder from a different build cannot receive a scan. Delayed matching control preserves work, and repeated resizing cannot keep a stalled preview alive.
- Deployment checks validate missing routes, reject special-use production names and restrict Access credentials to the independently approved preview origin.

- Unknown paths serve an inert 404 page. Only published fingerprinted files get long-lived asset headers. A waiting update no longer hides a failed offline check or cancels an active scan. Legacy shares expire and have a recovery path.
- Camera startup, early track termination, frame confirmation, device changes and zoom now have bounded recovery. Camera labels and keyboard focus survive delayed enumeration.
- Image scans reconcile detections across resolutions and backgrounds. The picker distinguishes different addresses on the same host and retains the selected position through review.
- Preserve leading UTF-8 byte order marks and rectangular QR Kanji. Mask ambiguous URI-like text, inspect embedded links in parameter names and message bodies, distinguish literal escape labels and disclose omitted structured fields.
- Corrected iPad and Windows Firefox installation instructions, the development site's network-reporting disclosure and the maskable icon's safe area.

- Builds and release checks now reject a public-key file that differs from the reviewed release identity. They also check the two-line file format used by Minisign 0.12. The missing-tool test works on machines with Minisign installed.

- Keep active scans through first worker control, handle a returning system picker, and recover verified offline files on a later launch.
- Show the domain before web actions, label embedded hosts and possible account actions, and keep partial fields out of clipboard actions.
- Read more noisy and transparent images, explain the pixel limit, distinguish QR Kanji from ordinary bytes, and label uncertain Japanese readings.
- Refresh pinned domain and IP inputs, keep empty hostname labels significant, and reject invalid capture dates.
- Resolve dependency references against actual components and test both release inventories with installed packages.

- The "How QRWarden works" steps group now exposes its accessible name. A bare `div` maps to the `generic` role, which prohibits naming, so assistive technology discarded the group's `aria-label` entirely; the group and its steps now carry list roles. The accessibility baseline asserts this rule specifically, because axe only ever reports it as an inconclusive result and it would otherwise stay invisible to CI.
- Update coordination includes both shell paths with query strings, so tabs serving a live review at either path can defer activation. Cloudflare deployment checks require query-preserving redirects.
- A structured report can no longer silently omit a field the parser did surface. Retaining the exact decoded payload reserves budget before the parsed rows are re-added, leaving less than the parser had, and the result of adding each row was discarded. A payload crafted to spend that budget early — a maximal SSID followed by the WPA2-Enterprise identities — rendered as an ordinary complete Wi-Fi report with the password row simply absent and nothing to indicate it had existed, while a device acting on the same code would still use it. Any report that cannot retain every parsed field now fails closed to the whole payload as masked, collapsed, inert evidence. `parseWifi` additionally stops discarding the same signal internally.
- A torch or zoom adjustment is now bounded by a deadline. Both paths advance the camera epoch before awaiting the track constraint, which cancels the scan loop's pending frame, and only restart it once that call returns — so a constraint that never settles would leave the preview live while nothing is decoded again, with no error and no way back. An overrun takes the existing failure path: previous value restored, control reported unavailable, scanning resumed. This is hardening of a confirmed code path rather than a fix for an observed field failure; no device was found that actually stalls this call.
- A selective MECARD contact report now states how many properties the code carried and how many were not shown, matching vCard. MECARD skips every key outside the supported contact set, so a payload carrying a `URL` rendered as an ordinary two-field contact with no indication anything had been left out. The exact payload was already retained as masked evidence; the count is what tells a reader to look at it.
- A first service-worker install no longer treats the intermediate `installed`/waiting state as completion while `registration.active` is still null. The client now follows that worker through activation before querying readiness or choosing the guarded reload fallback, covering a standards-valid timing the old tests skipped. The 75s poll and 120s outer budget remain failure guardrails rather than evidence that a slow install is healthy. The remaining Firefox flake can instead present as an unresponsive renderer/transport after earlier tests pass, so CI now uploads the failed first attempt even when its clean-browser retry passes, including a bounded lifecycle-or-transport snapshot.
- A share-intake unit test no longer fails intermittently: `File.lastModified` defaults to `Date.now()`, so an input fixture and the expectation it was compared against stopped being deeply equal whenever the two constructions straddled a millisecond boundary.
- Redeploying different content under a repeated release id no longer breaks the origin. Two builds that share a release id share one precache name, so a newly installing worker rewrote entries the still-active worker was serving from, and with no network fallback every navigation then failed until the visitor closed every tab. Install is now non-destructive and never deletes the shared cache, verification tolerates a sibling deployment's entries while still requiring its own to be byte-exact, and foreign entries are pruned at activation, when the activating worker is the cache's sole owner. This affected self-hosted redeploys, which build without `QRWARDEN_COMMIT`; official releases carry distinct release ids and were never exposed.
- Camera controls no longer disable themselves while their own task is in flight. Disabling a focused element removes it from the tab order and blurs it, stranding keyboard and screen-reader users mid-adjustment; the zoom, camera picker, and torch controls now stay focusable, announce pending work on the control group, and reject an overlapping gesture instead. The camera picker also no longer unmounts mid-switch when the device list is momentarily blanked.
- Dropping content that carries no files, such as selected text or a link, is now inert on every view instead of raising a "choose one image" error and moving the user off the current view. Navigation is still cancelled, matching the paste handler.
- A first visit no longer reloads the page over live work: the first-install control handoff waits for the runtime to go idle before its fallback reload, and browser tests settle the handoff before starting flows.
- The served Strict-Transport-Security policy now includes `includeSubDomains` and `preload` across the header, verification, baseline, and self-hosting contracts.
- Camera startup no longer stalls when orientation changes before metadata is ready, and stale overlapping camera switches cannot tear down the newest stream.
- Camera controls now identify the active track rather than assuming enumeration order, and iOS camera selectors avoid focus zoom.
- The locked application shell renders immediately while service-worker verification is pending instead of leaving slow mobile launches blank.
- Result-status symbols remain circular beside long headings, 280px cover-width viewports no longer pan horizontally, and multi-code rows reflow below 320px.
- Browser chrome now receives a first-paint theme color that matches the system preference and the app's dark header palette.
- Stale camera work, consumed multi-code previews, failed canvas draws, and deferred service-worker updates now recover without poisoning the next interaction or presenting a blank surface.
- The page behind an open confirmation dialog can no longer scroll on touch devices, and dialog overscroll is contained.
- Decoder intake now rejects malformed or oversized image structures earlier, validates ECI and typed worker results more strictly, and disposes raster, camera, and worker resources on bounded failure paths.
- Copied reports now use an explicit allowlist: decoded or unclassified structured content, structured secrets, URL path segments, and query/fragment names and values stay hidden, while reviewed origin/host/domain/port and structural presence or counts remain visible.
- Concurrent Web Share Target deliveries are correlated with one-time tokens, so overlapping shares cannot cross-wire files between tabs or consume another delivery's fallback.
- Every image-sourced failure now offers the image picker it already told the reader to use. `imageFallback` was only honoured beside a camera restart, so a no-code, oversized, unreadable, or interrupted image landed on a card whose single control returned to the home view — while its own body text said to choose the image again. The picker is now reachable without a camera action, and the control that returns to the scanner stays alongside it.
- Service-worker update coordination now includes application-shell tabs reached with query strings and preserves correct busy/idle behavior across overlapping share deliveries.
- Signed deployments prohibit `NEL`, `Report-To` and `Reporting-Endpoints` on live responses. The unsigned Pages site has a separate, narrowly checked Cloudflare reporting policy.
- Release readiness now requires exactly one dated changelog section for the package version, so an `Unreleased` heading cannot pass the release gate.
- Local `release:validate` retains a fail-closed `git verify-commit HEAD` gate, while fresh release-build containers rely on the exact-commit GitHub signature preflight instead of an unavailable maintainer keyring; GitHub API checks are also bound to the repository identity in release constants.
