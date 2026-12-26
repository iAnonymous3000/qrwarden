# QRWarden

[![CI](https://github.com/iAnonymous3000/qrwarden/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/iAnonymous3000/qrwarden/actions/workflows/ci.yml)
[![License: AGPL-3.0-or-later](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue)](LICENSE)
[![Status: pre-release](https://img.shields.io/badge/status-pre--release-orange)](SECURITY.md)

QRWarden is a pre-release, local-first progressive web app for inspecting QR codes before acting on them. Scans stay in the browser, decoded content is not uploaded, and the app does not visit a destination while analyzing it. It is intentionally a pre-action QR inspector, not a barcode generator, scan history, or automation suite.

![The QRWarden home view: scan with camera or choose an image, with the promise that scans stay in this browser](assets/readme-home.png)

## What it does

- Scans QR, Micro QR, rMQR, Data Matrix, and Aztec codes with a camera or from a local image, pasted image, dropped file, or (when installed on a platform supporting Web Share Target) the system share sheet.
- Accepts one static JPEG, PNG or WebP image up to 25,000,000 bytes, 16,777,216 pixels and 8,192 pixels per side. For larger photos, crop around the whole code and leave a clear border.
- Tries extra scales for image files and a white background on retry for transparent images. Camera scanning keeps its own frame budget.
- Shows the domain and full host before web actions. Embedded web hosts in supported content are optional, masked hints. QRWarden never follows them. An embedded link can require confirmation on the outer URL.
- Validates encoding markers against the original bytes. For QR Kanji, a strict Shift JIS reading must agree with the reader. Some unmarked byte sequences have several possible readings. Where shown, the Japanese alternative is labeled and hidden until requested. Mixed encodings can remain undecodable.
- Highlights observable URL, hostname, Unicode, control-character, link-shortener, and payload properties, with a plain-language glossary for every signal.
- Copies individual fields as displayed, including visible escapes. A truncated field cannot be copied. The redacted summary can include the domain, origin and structural counts. It excludes embedded hosts, secrets, path segments, and query or fragment names and values.
- Works offline while the verified application files remain available. Opening or reloading the app online can restore missing files from the same release. A missing reader during a scan requires a reload and a fresh scan.
- Follows the browser language for its interface (English and Spanish).

QRWarden reports evidence, not reputation. It does not label a destination safe, trusted, malicious, clean, or verified.

## Privacy and security model

QRWarden has no account, analytics, telemetry, advertising, scan-history service, or application backend. Inspection does not fetch decoded destinations, redirects, favicons, certificates, DNS answers, previews, or blocklist results.

The implementation uses a bounded decoder worker, an inert renderer, object-bound action handling, strict Content Security Policy, closed production artifacts, hash-pinned analyzer data, and reproducible-build checks. The detailed boundaries and residual risks are documented in [PRIVACY.md](PRIVACY.md) and [THREAT_MODEL.md](THREAT_MODEL.md).

## Project status

### Current public build

As of 26 December 2026, the existing Cloudflare Pages site at `qrwarden.pages.dev` remains online as an unsigned development build. Automatic production and preview deployments are paused. Existing Pages previews require Cloudflare Access. The public build predates the repairs on this branch. See the [hosting notes](docs/DEPLOY_CLOUDFLARE.md) before changing either service.

### Implemented now

The current source implements the local inspection pipeline, report and action boundaries, installable offline shell, release artifact contracts, and automated source, unit, browser, build, and reproducibility checks. It is still pre-release and is not supported for production use.

### Pending before the first signed public release

The first signed public release is still blocked on real operator-controlled facts and external evidence: name/domain clearance, canonical domain and DNS release-key owner, two maintainer identities, an offline Minisign key, final privacy/operator details, protected release settings, a dated version changelog, independent review, physical-device evidence, and the signing ceremony. Placeholder values in `release/constants.json` are deliberate development sentinels; they keep ordinary development builds possible, while the release gate rejects them.

**Two maintainer identities means two people, not two rows in a config file.** [SIGNING.md](SIGNING.md) requires a second human to independently re-verify the complete signed set offline in a clean environment, both before upload and again against the downloaded draft assets. A sole maintainer can satisfy every automated gate listed here and still be unable to ship. This is the largest human blocker in the project.

**The first signed deployment to the canonical domain is a beta or release rehearsal.** The current Pages build cannot serve as the previous signed release. The canonical workflow verifies an Access-protected preview before attaching the domain. See the [release process](RELEASE.md) for the bootstrap and rollback procedure.

Release automation currently stops at an approved unsigned candidate. Before approval, it reads back and fail-closed verifies both SLSA provenance and CycloneDX attestations for the exact seven-file candidate, requiring at least two distinct matching bundles for each predicate. Offline signing, independent signed-set verification by a second maintainer, draft upload/readback, deployment, and publication remain operator-run gates that one person cannot complete alone. An automated signed-set finalizer and the deterministic key-transition/recovery statement path are not implemented yet; [RELEASE.md](RELEASE.md) and [SIGNING.md](SIGNING.md) state the current boundary.

### Pending before stable v1

Stable v1 additionally requires independent security review, physical current and previous platform testing with the exact signed build, and the rollback and watchdog drills. **Those drills cannot be satisfied by the first deployment**: they require a later release performed against the retained earlier signed artifact as the verified previous version. The initial launch must not be described as satisfying that gate. [RELEASE.md](RELEASE.md) is authoritative for both gates.

### Dated maintenance work

The analyzer inputs were checked against upstream on 2026-12-26. The Public Suffix List is pinned to its December 23 snapshot. IPv4 and IPv6 registry update dates are tracked independently. All 18 pinned Unicode 17 inputs matched upstream byte for byte. This is a recheck of the pinned profile. A migration to Unicode 18 needs separate review.

Run `npm run check:data-freshness` to check the 90-day release window. It warns 21 days ahead. Before refreshing, fetch and compare upstream bytes, review rule changes, update `data-src/*/provenance.json` and `release/data-status.json`, then run `npm run data:generate`. Check the generated differences and update the corresponding test expectations and release component hashes. A date change alone does not verify the data.

## Quick start

The toolchain is locked to Node.js 24.18.0 and npm 11.16.0. Dependencies are exact pins and the committed lockfile is authoritative.

```sh
npm ci --ignore-scripts=false --strict-allow-scripts
npm run dev
```

The committed `.npmrc` makes plain npm installs skip lifecycle scripts and keeps strict allowlist enforcement enabled if scripts are intentionally turned back on. The pinned npm 11.16.0 runtime natively reads the exact reviewed `allowScripts` entries; CI exercises approved, denied, and unreviewed synthetic hooks before installing the repository graph, and the explicit flags above fail closed on an unclassified hook.

**Toolchain:** `engine-strict` is enabled, so any other Node or npm version fails the install. [CONTRIBUTING.md](CONTRIBUTING.md) shows the exact `nvm` and `fnm` commands for installing the pinned Node 24.18.0 and npm 11.16.0.

Run the full local verification suite for every source or release change:

```sh
npm run validate
npm run build
npm run verify:reproducible
npx playwright install chromium firefox webkit
npm run test:browser
```

`npm run data:generate` deterministically rebuilds the pinned PSL, IANA, and Unicode analyzer modules. It is needed only when reviewing a data update.

## Release engineering

Run `npm run release:status` for a read-only report of pending settings, commit signature, release context and Wrangler files. To preview approved public inputs one at a time, follow [Prepare the first release locally](RELEASE.md#prepare-the-first-release-locally). The preview leaves the development site and deployment controls untouched.

Releases are produced by a fail-closed pipeline. The source is not presented as a signed public release until operator identity, canonical-domain, signing, deployment, and live-verification gates all pass. `npm run release:validate` is the automated local release gate: it requires `git verify-commit HEAD` to succeed against the maintainer's local trust configuration, requires the exact reproducible-release environment described below, rejects placeholder release constants, and runs the repository's source, build, reproducibility, unit, release, and browser checks. It does not perform the manual or hosted evidence gates in the release runbook.

```sh
npm run validate:constants:development
npm run validate:constants:release

# Set the reproducible release environment described in REPRODUCIBLE_BUILDS.md.
export QRWARDEN_COMMIT="$(git rev-parse HEAD)"
export SOURCE_DATE_EPOCH="$(git show -s --format=%ct HEAD)"
export TZ=UTC LC_ALL=C LANG=C
umask 022
npm run release:validate
```

The development constants check intentionally accepts the committed sentinel values. The release constants check and `release:validate` reject every placeholder; the latter also requires a locally verifiable signed commit and the complete automated source, artifact, and browser gates.

The production build verifies the reader WASM hash, emits fixed same-origin workers, verifies precache integrity and size, generates route-specific security headers, rejects source maps, and enforces a closed artifact contract. The dispatch-only release workflow adds two independent digest-pinned builds, normalized archives and manifests, an SBOM, a license report, fail-closed attestation readback, and byte-for-byte candidate comparison. Deployment, verification, and rollback follow [RELEASE.md](RELEASE.md) and [docs/DEPLOY_CLOUDFLARE.md](docs/DEPLOY_CLOUDFLARE.md); artifact signing follows [SIGNING.md](SIGNING.md).

## Documentation

- [Contributing](CONTRIBUTING.md)
- [Support](SUPPORT.md)
- [Code of conduct](CODE_OF_CONDUCT.md)
- [Security policy](SECURITY.md)
- [Privacy policy](PRIVACY.md)
- [Threat model](THREAT_MODEL.md)
- [Self-hosting](SELF_HOSTING.md)
- [Reproducible builds](REPRODUCIBLE_BUILDS.md)
- [Release process](RELEASE.md)
- [Cloudflare release operations](docs/DEPLOY_CLOUDFLARE.md)
- [Release signing](SIGNING.md)
- [Dependencies and provenance](DEPENDENCIES.md)
- [Browser support](docs/BROWSER_SUPPORT.md)
- [Changelog](CHANGELOG.md)

Do not open a public issue for a suspected vulnerability. Follow the private-reporting instructions in [SECURITY.md](SECURITY.md).

## License

QRWarden's original source code and documentation are licensed under AGPL-3.0-or-later except where a file says otherwise. Vendored packages and analyzer data retain their upstream licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and [DEPENDENCIES.md](DEPENDENCIES.md). Copyright remains with the respective contributors and upstream rightsholders.
