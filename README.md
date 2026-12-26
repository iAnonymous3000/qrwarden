# QRWarden

[![CI](https://github.com/iAnonymous3000/qrwarden/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/iAnonymous3000/qrwarden/actions/workflows/ci.yml)
[![License: AGPL-3.0-or-later](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue)](LICENSE)
[![Status: pre-release](https://img.shields.io/badge/status-pre--release-orange)](SECURITY.md)

**See where a QR code points before opening it.** QRWarden reads the code on your device and shows the destination, including the full hostname. It keeps the image and decoded contents in your browser and never visits the destination during inspection.

[Try the unsigned development build](https://qrwarden.pages.dev/) · [Run locally](#quick-start) · [How privacy works](PRIVACY.md) · [Release status](#project-status)

![QRWarden home screen with camera and image input and the Ready offline indicator](assets/readme-home.png)

## Try a sample

Save [this sample QR image](tests/corpus/before-at.png), then select **Choose an image** in QRWarden. The text before the `@` can look like a different site. Look for the full host `books.example.org` and the domain `example.org`. QRWarden disables opening this address.

<details>
<summary>See the sample result on a phone-sized screen</summary>

<img src="assets/readme-review.png" width="320" alt="QRWarden disables opening, explains the at sign and highlights example.org as the domain to check.">

</details>

## What it does

- **Scan or import.** Use the camera, choose a file, paste or drop an image, or share one from a supported system share sheet. QRWarden reads QR, Micro QR, rMQR, Data Matrix and Aztec codes.
- **Inspect the address.** Check the domain, full host and signals such as shortened links, unusual Unicode or control characters. Embedded hosts stay masked until you ask to see them. QRWarden explains what it sees and cannot establish whether a site is safe.
- **Choose what to copy.** Copy a complete field as displayed, including visible escapes. The redacted summary can include the domain, origin and structural counts. It omits embedded hosts, secrets, paths, and query or fragment names and values.
- **Work offline.** Wait for **Ready offline** before disconnecting. If the browser removes a required file, reload while online and scan again. QRWarden never fetches a missing decoder during a scan.
- **Use English or Spanish.** The interface follows your browser language. Some technical evidence remains in English.

<details>
<summary>Image limits and text encoding</summary>

Choose one still JPEG, PNG or WebP up to 25,000,000 bytes, 16,777,216 pixels and 8,192 pixels per side. For larger photos, crop around the whole code and leave a clear border. For files, QRWarden can retry at other scales or add a white background behind transparent pixels. Camera scanning has its own frame budget.

QRWarden checks encoding markers against the original bytes. QR Kanji requires a strict Shift JIS reading that agrees with the reader. Some unmarked bytes have several possible readings. When available, the alternative Japanese interpretation stays hidden until requested. Mixed encodings can remain undecodable.

</details>

## Privacy and security model

The QRWarden app has no account, analytics, telemetry, advertising, scan-history service, or backend. Inspection does not fetch decoded destinations, redirects, favicons, certificates, DNS answers, previews, or blocklist results.

The implementation uses a bounded decoder worker, an inert renderer, object-bound action handling, strict Content Security Policy, closed production artifacts, hash-pinned analyzer data, and reproducible-build checks. The detailed boundaries and residual risks are documented in [PRIVACY.md](PRIVACY.md) and [THREAT_MODEL.md](THREAT_MODEL.md).

## Project status

### Current public build

[qrwarden.pages.dev](https://qrwarden.pages.dev/) serves an unsigned development build. It can differ from `main`. To identify the installed build, open **About → Technical and release details** and compare the commit after `+` with the [commit history](https://github.com/iAnonymous3000/qrwarden/commits/main/). Cloudflare Pages publishes from `main` only after all GitHub push checks pass for that commit and its files match the distribution tested by CI. Automatic preview builds are disabled. Preview URLs require Cloudflare Access. See the [hosting notes](docs/DEPLOY_CLOUDFLARE.md).

On this site, browsers that support network error reporting can send Cloudflare the URL of a failed request. QRWarden keeps scan contents out of these URLs. See [what the host can observe](PRIVACY.md#network-traffic).

### Pending before the first signed public release

QRWarden is pre-release software. Production use remains unsupported. The [candidate checklist](RELEASE.md#candidate-gate) covers name and domain clearance, operator and privacy details, the DNS record, offline signing key, two consenting maintainers, protected release settings, a dated changelog, independent review and physical-device tests.

The workflow produces an unsigned candidate and checks provenance and SBOM attestations. [Signing and verification](SIGNING.md) require two people. A second maintainer must independently verify the signed files offline before upload and again after downloading the draft. Upload, deployment and publication are manual. The signed-set finalizer and key recovery tooling are still pending.

### Pending before stable v1

The first signed deployment is a beta or release rehearsal. The [stable v1 checks](RELEASE.md#stable-v1-gate) require independent review, tests on current and previous physical platforms, and rollback and watchdog drills against an earlier signed release. Retain the signed beta for those drills. The unsigned Pages build cannot serve as that baseline.

### Dated maintenance work

The analyzer inputs were checked against upstream on 2026-12-26. The Public Suffix List is pinned to its December 23 snapshot. IPv4 and IPv6 registry update dates are tracked independently. All 18 pinned Unicode 17 inputs matched upstream byte for byte. This is a recheck of the pinned profile. A migration to Unicode 18 needs separate review.

Run `npm run check:data-freshness` to check the 90-day release window. It warns 21 days ahead. Before refreshing, fetch and compare upstream bytes, review rule changes, update `data-src/*/provenance.json` and `release/data-status.json`, then run `npm run data:generate`. Check the generated differences and update the corresponding test expectations and release component hashes. A date change alone does not verify the data.

## Quick start

Use **Node.js 24.18.0** and **npm 11.16.0**. Other versions fail the install. [Contributing](CONTRIBUTING.md) has setup instructions for nvm and fnm.

```sh
npm ci --ignore-scripts=false --strict-allow-scripts
npm run dev
```

The local dev server supports interactive development. To test the offline app with its service worker and response headers, use `npm run build` followed by `npm run serve:dist`.

The checked-in npm configuration skips installation scripts by default. The explicit flags above allow only the reviewed hooks in [the dependency policy](DEPENDENCIES.md).

### Verify a checkout

```sh
export QRWARDEN_COMMIT="$(git rev-parse HEAD)"
npm run validate
npm run build
npm run verify:reproducible
npx playwright install chromium firefox webkit
npm run test:browser
```

For a comparison with the Linux CI build, follow [Reproducible builds](REPRODUCIBLE_BUILDS.md). Use `npm run data:generate` only when reviewing an update to the pinned analyzer data.

## Release engineering

Run `npm run release:status` to see pending public inputs, commit signature, release context and Wrangler configuration. This check is read-only. [Local preparation](RELEASE.md#prepare-the-first-release-locally) lets you preview each approved input before writing changes.

The development build accepts placeholders. The release checks reject them and require a locally verifiable signed commit and a clean, reproducible environment. Follow the [release process](RELEASE.md) for the automated checks, two independent builds, attestation checks and manual approvals.

## Documentation

- **Using QRWarden** · [Browser support](docs/BROWSER_SUPPORT.md) · [Privacy](PRIVACY.md) · [Support](SUPPORT.md)
- **Contributing** · [Setup and tests](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Changelog](CHANGELOG.md)
- **Reviewing the code** · [Threat model](THREAT_MODEL.md) · [Security policy](SECURITY.md) · [Dependencies](DEPENDENCIES.md)
- **Building and hosting** · [Self-hosting](SELF_HOSTING.md) · [Reproducible builds](REPRODUCIBLE_BUILDS.md) · [Cloudflare](docs/DEPLOY_CLOUDFLARE.md)
- **Releasing** · [Release process](RELEASE.md) · [Signing](SIGNING.md)

Do not open a public issue for a suspected vulnerability. Follow the private-reporting instructions in [SECURITY.md](SECURITY.md).

## License

QRWarden's original source code and documentation are licensed under AGPL-3.0-or-later except where a file says otherwise. Vendored packages and analyzer data retain their upstream licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and [DEPENDENCIES.md](DEPENDENCIES.md). Copyright remains with the respective contributors and upstream rightsholders.
