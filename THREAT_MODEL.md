# Threat model

Updated 2026-12-29 UTC for development builds. Independent release review is pending.

**Current protection.** The public Pages service runs unsigned development builds. The app enforces the inspection restrictions below. CI checks the tested distribution and a separate workflow compares responses after deployment. A public readback cannot establish account security, administrative settings, every edge response or the state of an offline copy.

**Required before release.** The controls below for two independent operators, signatures, external rebuilds, DNSSEC, production hosting and independent alerts describe the acceptance criteria. No signed release, production deployment or successful rollback drill is claimed. The repository contains checks and procedures. People must verify account custody, reviewer independence, incident communication, device behavior and the deployed service separately.

## Security objective

QRWarden lets a person inspect untrusted QR input without that input causing navigation, network access, executable markup, resource loading, persistent retention, or an automatic privileged action. It reports observable properties and never claims a destination is safe, malicious, trusted, clean, verified, or low/high risk.

## Protected assets

- decoded images, frames, bytes, strings, filenames, and structured fields;
- the user's destination choice, clipboard, camera permission, and browsing context;
- report integrity and object identity across asynchronous work;
- offline application integrity, release artifacts, signing keys, and update state;
- the privacy promise that scanning and inspection create no destination egress.

## Trust boundaries

Treat camera frames, files, system shares and decoded values as untrusted. The [scan lifecycle](docs/SCAN_LIFECYCLE.md) identifies who owns each resource. Camera and file controllers feed a disposable decoder worker. It checks file structure, rasterizes images, loads the local WASM reader, validates detected symbols and derives displayed text from bytes. The document receives bounded results. The analyzer constructs immutable reports. The renderer treats their values as text. Only explicit action brokers may copy or open a reviewed value.

The current install manifest omits `share_target`. A system share from an older installation and a form from an unrelated site can both reach the legacy route. Only the original Pages origin and a loopback test server retain the handler. A controlling worker on a new public origin rejects the legacy path locally. A controlling worker limits the multipart body and hands the file to the page in memory using a one-time token. That token pairs the file with the receiving page. It cannot establish who sent the request. Without interception the request could reach the host. The app cannot retract such a request. Prefer direct file selection for private images.

The application origin, service worker, browser, operating system, Cloudflare static host, GitHub, npm packages, pinned build container, release tooling, signing ceremony, and DNSSEC trust anchor are distinct boundaries. Deployment secrets and the signing secret key never enter application code or artifacts.

## Primary threats and controls

| Threat | Required controls |
|---|---|
| Parser exploitation or resource exhaustion | Disposable worker, bounded dimensions/bytes/results, structural image walkers, monotonic deadlines, termination and generation tokens. Only a timely first detection can extend the file check once, up to eight seconds total. |
| Unsolicited legacy share | Reject evidence of a foreign origin before reserving a slot or parsing the body. A request with missing or opaque metadata can still occupy a slot. Never preview a name or image. Require an explicit user action in the visible receiving page before decoding. |
| Oversized share or stalled sender | Count streamed bytes before parsing even without a declared length. Limit the entire form to 25,000,000 bytes plus 64 KiB, time out after ten seconds and bound admitted shares. |
| Unsupported or misleading decoder output | Version and format checks for QR Model 2, Micro QR, rMQR, ECC200 Data Matrix and Aztec. Validate `bytesECI` against the raw bytes. For unmarked QR payloads containing possible Kanji pairs, check whole readings against the reader. Disagreement can remove a reading or restrict actions. Displayed strings come from bytes. No structured-append reassembly. |
| Markup or script injection | Text-only rendering, no HTML/CSS sinks, strict CSP, feature-aware Trusted Types, mutation tests, payload-derived live-attribute ban |
| Destination egress during inspection | `connect-src 'none'` in the document, DNS prefetch disabled, no remote previews or reputation lookups, browser request and resource-hint checks, a Chromium resolver check, separate explicit Open path |
| Stale asynchronous action | Retire the active view and confirmation immediately. Check report identity, work generation and visibility. Permit one outstanding clipboard write per page. A competing copy requires a fresh gesture after settlement. |
| Mistaken recipient | Name the complete parser-derived host first. Distinguish shared publishing platforms, shared suffixes, login text and local addresses without inferring trust. Treat likely addresses without a web protocol as masked, inspection-only text. Offline lists cannot prove publisher identity or where a redirect ends. An incomplete or inconsistent presentation can only remove permissions. |
| Click substitution or automatic navigation | Show the full address before every opening. Require distinct trusted actions for review and navigation. Bind single-use approval to the current report and exact address, then revalidate immediately before navigation. |
| Re-scanning a chooser screenshot | A second reader could extract credentials from even a small thumbnail. Return detections and dimensions from the worker and draw a position map. Keep photo pixels and code patterns out of the chooser. Types, positions and first-site names can still identify a scan. |
| Reader from another deployment | The worker checks its build name before loading the reader. The page checks the worker’s matching ready message before sending any file or camera bitmap. The identity is public and detects accidental skew. An origin that serves altered code can also forge that value. |
| Camera or lifecycle leakage | Release tracks, workers and input bitmaps on cancellation, hiding or replacement. Re-mask reports and retire actions. Geometry changes clear pending matches and keep the original deadline during a presentation wait. Verify a late first controller before resuming. A busy tab defers an update. An incompatible controller invalidates the scan. |
| Cache/update substitution | Hash-and-length allowlist, install and launch verification, release-consistency checks. Repair the active release on app navigation or the waiting release during coordinated update preparation. Use fixed same-origin manifest paths for that release. |
| Supply-chain compromise (release requirements) | Pin packages, WASM and images. Isolate both builds from attestation credentials. Compare their complete results with Git source and the browser-tested manifest on fresh runners. Require an independently recorded rebuild outside GitHub, independent approval, a single dispatch attempt, attestation readback, the retained approval digest, Minisign signatures and the DNSSEC key anchor. |
| Deployment drift (production requirements) | Closed artifact/header/permissions contracts, static-assets-only Cloudflare baseline, inert missing routes, captured version IDs, credentials bound to one independently verified preview origin, zero-percent override smoke, drift monitoring and client recovery after rollback |

## Destination privacy checks

The browser tests inspect a synthetic `.invalid` address through the confirmation step without opening it. They monitor browser-context requests and changes to the document that could trigger navigation, prefetching or speculative connections. Chromium also exposes service-worker requests to the test.

The [storage check](tests/browser/inspection-storage.spec.ts) compares cookies, web storage, IndexedDB database counts, history state and Cache Storage digests in fresh contexts in Chromium, Firefox and WebKit. It checks a link confirmation, a revealed mail subject and a new tab after closing the first one. This covers app-visible storage at those checkpoints. Browser history databases, HTTP caches, temporary files and operating system storage require independent inspection.

A separate Chromium process records resolver requests in NetLog. It maps the scanned name and a control name to distinct loopback aliases. The control must reach the local test server and appear in the resolver events. The scanned name and its alias must remain absent from those events. The test discards its temporary log. This evidence covers the exercised flow in the tested Chromium build. It does not measure DNS packets on the operating system or establish resolver behavior in other browsers.

## Residual risks

The browser can complete an already requested clipboard write after dismissal. QRWarden cannot coordinate clipboard contents across applications or tabs. JavaScript strings are immutable and garbage collectors may copy them, so QRWarden minimizes lifetime and remasks presentation but cannot prove memory zeroization. Browser memory, swap, screenshots, screen recording, camera and OS internals, clipboard synchronization, extensions, accessibility tools, and a compromised device remain outside the app's guarantees. A decoder or browser zero-day can cross the worker boundary. Opening a destination deliberately exposes a request to that destination and its infrastructure. Unicode and registry snapshots may contain upstream or implementation errors and can age between reviewed updates. Offline availability depends on browser storage remaining present.

The build and hosted checks share source, tools and provider trust. Identical outputs can carry the same underlying mistake. An approver account ID cannot establish separate human custody. Keep the approved digest and historical public keys independently, and require external review before signing.

The system also relies on maintainers protecting repository, DNS, Cloudflare, and offline signing credentials. Once deployed, independent builds and an external DNS trust anchor can help a verifier detect some substitutions. They cannot guarantee custody of the accounts serving a browser. A signature helps someone checking a download. An ordinary website visit depends on the origin and its operators.

## Review cadence

Update this model at every milestone, dependency/data change, new browser capability, security finding, release-key transition/recovery, or material architecture change. Stable v1 requires independent security review and physical-device validation against the exact signed candidate.
