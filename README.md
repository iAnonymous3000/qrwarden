# QRWarden

[![CI](https://github.com/iAnonymous3000/qrwarden/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/iAnonymous3000/qrwarden/actions/workflows/ci.yml)
[![License: AGPL-3.0-or-later](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue)](LICENSE)
[![Status: pre-release](https://img.shields.io/badge/status-pre--release-orange)](SECURITY.md)

**See what a QR code contains before you act.** Use the camera or choose a screenshot. QRWarden reads the code in your browser, shows the first site a link names and explains anything worth checking. Nothing in the code opens automatically. QRWarden cannot tell who operates the site or where it might redirect you.

[Try the unsigned development build](https://qrwarden.pages.dev/) · [Run locally](#quick-start) · [How privacy works](PRIVACY.md) · [Release status](#project-status)

![QRWarden home screen with camera and image input and the Ready offline indicator](assets/readme-home.png)

## Try a sample

Save [this sample QR image](tests/corpus/before-at.png), then select **Choose an image** in QRWarden. The text before the `@` can look like a different site. The first site is **`books.example.org`**. Its main domain is `example.org`. QRWarden disables opening because the login text can be misleading. **Show original address** reveals the exact spelling, which may include a password. **Scan again** clears the result and returns to the scanner.

<details>
<summary>See the sample result on a phone-sized screen</summary>

<img src="assets/readme-review.png" width="320" alt="First site after the at sign is books.example.org, under example.org. Opening is disabled.">

</details>

## What it does

- **Scan or import.** Use the camera, choose a file, or paste or drop an image. If an older installation still appears in the [system share menu](PRIVACY.md#sharing-from-another-app), open QRWarden and use **Choose an image** instead. Discard unexpected shares.
- **Match the code.** QRWarden reads QR, Micro QR, rMQR, Data Matrix and Aztec codes. When several appear, match the number and position on the map or list to your image. The map shows positions without displaying the image or scannable codes. A single camera result shows its approximate position in the frame. The reader can miss a small or damaged neighbor. If in doubt, aim at one code or crop around it with a clear border.
- **Decide what to do.** Check the first site against a source you trust. On a shared platform, a familiar name may tell you who hosts a page without telling you who wrote it. If you are unsure, leave the link closed and find the official app or site another way. For every link you can open, **Review link…** displays the complete destination on your device, even if there are no warnings. Check the path, query and fragment. Two codes on one site can lead to different places. Choose **Cancel** to stay in QRWarden or **Open link** to pass the complete address to your browser or another app. Some links and all non-web codes are for inspection only. The look-alike check can miss spelling imitations made entirely with ordinary ASCII characters, such as a zero in place of the letter o. QRWarden gives no safety verdict.
- **Inspect possible addresses.** QRWarden recognizes some addresses without a web protocol, such as `www.example.org` and `bit.ly/example`. Reveal the host separately from the full text. These results cannot open a link. QRWarden never adds a missing protocol. Ambiguous names, such as filenames, can still appear as text.
- **Check payment details separately.** Some payment codes, including EMV and SEPA transfer details, may appear as text. QRWarden cannot verify the recipient or amount.
- **Choose what to copy.** Copy the original text when offered or a complete field as displayed, including visible escapes. The redacted summary omits private fields, embedded hosts, path segments and parameter names and values. Preview the summary first. It can still include identifying site names, with dots written as `[.]` to reduce automatic linking. Check before pasting.
- **Work offline.** Wait for **Ready offline** in the tab or installed app you’ll use. Keep a private tab open. A new tab may need an internet connection. If the browser removes a required file, reload while online and scan again. QRWarden can repair offline files when you load the app or prepare an update. A missing decoder during a scan prompts you to reload.

<details>
<summary>Image limits and text encoding</summary>

Choosing a code discards the others. If you leave the chooser, scan again to rebuild the list. Leaving a finished review hides private fields again. If a release or reader check is inconclusive when you return, the app can retain the result in memory with actions locked. Use **Check again** or **Clear result**. A confirmed version mismatch, reload or closed tab can discard it.

The scanner shows the limits before you choose a file. Choose one still JPEG, PNG or WebP up to 25,000,000 bytes, 16,777,216 pixels and 8,192 pixels per side. A 24 MP image at full resolution exceeds the pixel limit. Crop larger photos around the whole code and leave a clear border. For files, QRWarden can combine detections from two resolutions or two backgrounds. A second pass to check a detection can extend the five-second deadline to at most eight seconds total. If confirmation times out or readings conflict, QRWarden can report that it detected a code while withholding its unconfirmed contents. Try a closer crop.

QRWarden aims to sample the camera six times per second and can skip intermediate video frames. To confirm a result, two consecutive samples from distinct frames must agree. If new frames stop arriving during scanning, QRWarden stops the camera and offers **Resume scanning**.

QRWarden checks encoding markers against the original bytes. It supports Latin-1, Shift JIS and UTF-8. QR Kanji requires a strict Shift JIS reading that agrees with the reader. Some unmarked bytes have several possible readings. When available, the alternative Japanese interpretation stays hidden until requested. A mixed Kanji and byte-mode address can be inspected without opening it. Unsupported or uncertain encodings stay available as bytes.

Some phone, map, contact and authenticator formats get a tentative label. They stay masked and cannot place calls, open other apps or configure accounts. If a code contains another possible web address but its site is unclear, QRWarden can warn without naming the site. Any site can redirect, even when there is no short-link warning.

</details>

## Privacy and security model

The QRWarden app has no account, analytics, telemetry, advertising, scan-history service, or backend. Inspection does not fetch decoded destinations, redirects, favicons, certificates, DNS answers, previews, or blocklist results.

The implementation uses a bounded decoder worker, an inert renderer, object-bound action handling, strict Content Security Policy, closed production artifacts, hash-pinned analyzer data, and reproducible-build checks. The detailed boundaries and residual risks are documented in [PRIVACY.md](PRIVACY.md) and [THREAT_MODEL.md](THREAT_MODEL.md).

## Project status

### Current public build

[qrwarden.pages.dev](https://qrwarden.pages.dev/) is for testing only. It serves an unsigned development build and can differ from `main`. In **About → Technical and release details**, compare the commit after `+` with the [commit history](https://github.com/iAnonymous3000/qrwarden/commits/main/). An installed copy stays on this origin. A new public address will require a [separate installation](docs/DEPLOY_CLOUDFLARE.md#installed-development-copies).

The [Pages gate](docs/DEPLOY_CLOUDFLARE.md#current-pages-project) checks push CI and the tested distribution. The [deployment check](https://github.com/iAnonymous3000/qrwarden/actions/workflows/pages-readback.yml) compares the public files, headers, redirects and missing paths after successful push CI and on a six-hour schedule. A passing check shows what was served at that time. Account settings and deployment permissions require separate verification. Release signatures protect downloaded files. A page cannot verify its own authenticity.

On this site, browsers that support network error reporting can send Cloudflare the URL of a failed request. QRWarden keeps scan contents out of these URLs. See [what the host can observe](PRIVACY.md#network-traffic).

### Pending before the first signed public release

QRWarden is pre-release software. Production use remains unsupported. The [candidate checklist](RELEASE.md#candidate-gate) covers name and domain clearance, operator and privacy details, the DNS record, offline signing key, two consenting maintainers, [approved Git signing keys](RELEASE.md#enroll-commit-signers), protected release settings, a dated changelog, independent review, physical-device tests and a [moderated comprehension study](docs/COMPREHENSION_STUDY.md). The [camera comparison](CONTRIBUTING.md) uses simulated streams. It cannot establish reliability or memory use on real phones.

The workflow produces an unsigned candidate and checks provenance and SBOM attestations. [Signing and verification](SIGNING.md) require two people. Both maintainers check the [unsigned candidate](SIGNING.md#check-the-unsigned-candidate-before-signing) before signing. A second maintainer independently verifies the signed files offline before upload and again after downloading the draft. Verification uses the approved archive manifest digest retained separately from the download and a matching [rebuild outside GitHub](REPRODUCIBLE_BUILDS.md#independent-rebuild-before-signing) before signing. [Key changes](docs/KEY_CHANGE.md) require additional signed files and independent recovery drills. Assembly, upload, deployment and publication are manual.

### Pending before stable v1

The first signed deployment is limited to a beta or release rehearsal. Before general release, the [stable v1 checks](RELEASE.md#stable-v1-gate) require independent review, tests on current and previous physical platforms, and rollback and watchdog drills against an earlier signed release. Retain the signed beta for those drills. The unsigned Pages build cannot serve as that baseline.

### Dated maintenance work

The Public Suffix List, IPv4 and IPv6 registries and all 18 pinned Unicode 17 inputs were checked on 2026-12-26. On 2026-12-27 the [IANA special-use domain registry](data-src/iana/special-use-provenance.json) was captured and the original 22 shortener entries were reviewed. On 2026-12-29 the [reviewed lists](data-src/qrwarden/REVIEW.md) grew to 23 shorteners and four shared publishing hosts. These are offline classifications. They cannot establish whether a particular address redirects. The [Unicode 18 migration](DEPENDENCIES.md#unicode-profile-changes) requires a separate review.

Run `npm run check:data-freshness` to check the 90-day release window. It warns 21 days ahead and separately flags the security contact file 60 days before expiry. Follow the [data maintenance instructions](DEPENDENCIES.md) to compare upstream bytes and review rule changes. Update the affected provenance records and `release/data-status.json`. The IANA special-use registry has its own `data-src/iana/special-use-provenance.json`. For shorteners and shared publishing hosts, update `data-src/qrwarden/REVIEW.md` and its provenance hashes. Run `npm run data:generate`, inspect the differences and update the corresponding test expectations and release component hashes. A date change alone does not verify the data.

## Quick start

Use **Node.js 24.18.0** and **npm 11.16.0**. Other versions fail the install. [Contributing](CONTRIBUTING.md) has setup instructions for nvm and fnm.

```sh
npm ci --ignore-scripts=false --strict-allow-scripts
npm run dev
```

The local dev server supports interactive development. To test the offline app with its service worker and response headers, set `QRWARDEN_COMMIT` as shown below, then run `npm run build` followed by `npm run serve:dist`.

The checked-in npm configuration skips installation scripts by default. The explicit flags above allow only the reviewed hooks in [the dependency policy](DEPENDENCIES.md).

### Verify a checkout

```sh
npx playwright install chromium firefox webkit
export QRWARDEN_COMMIT="$(git rev-parse HEAD)"
npm run validate
npm run build
npm run verify:reproducible
npm run test:browser
```

For a comparison with the Linux CI build, follow [Reproducible builds](REPRODUCIBLE_BUILDS.md). Use `npm run data:generate` only when reviewing an update to the pinned analyzer data.

## Release engineering

Run `npm run release:status` to see pending public inputs, commit signature, release context and Wrangler configuration. This check is read-only. [Local preparation](RELEASE.md#prepare-the-first-release-locally) lets you preview each approved input before writing changes.

The operator can run `npm run release:policy` with GitHub CLI access to [check the repository settings](docs/REPOSITORY_POLICY.md). The development build accepts placeholders. The release checks reject them and require a locally verifiable signed commit and a clean, reproducible environment. Follow the [release process](RELEASE.md) for the automated checks, two independent builds, attestation checks and manual approvals.

## Documentation

- **Using QRWarden** · [Browser support](docs/BROWSER_SUPPORT.md) · [Privacy](PRIVACY.md) · [Support](SUPPORT.md)
- **Contributing** · [Setup and tests](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Changelog](CHANGELOG.md)
- **Reviewing the code** · [Scan lifecycle](docs/SCAN_LIFECYCLE.md) · [Threat model](THREAT_MODEL.md) · [Security policy](SECURITY.md) · [Dependencies](DEPENDENCIES.md)
- **Building and hosting** · [Self-hosting](SELF_HOSTING.md) · [Reproducible builds](REPRODUCIBLE_BUILDS.md) · [Cloudflare](docs/DEPLOY_CLOUDFLARE.md)
- **Releasing** · [Release process](RELEASE.md) · [Signing](SIGNING.md)

Do not open a public issue for a suspected vulnerability. Follow the private-reporting instructions in [SECURITY.md](SECURITY.md).

## License

[QR Code is a registered trademark of DENSO WAVE INCORPORATED.](https://www.qrcode.com/en/faq.html)

In **About → Source code and licenses**, find the source revision and open the offline notices file. The [development site’s notices](https://qrwarden.pages.dev/notices.txt) identify its deployed revision.

QRWarden's original source code and documentation are licensed under AGPL-3.0-or-later except where a file says otherwise. Vendored packages and analyzer data retain their upstream licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and [DEPENDENCIES.md](DEPENDENCIES.md). Copyright remains with the respective contributors and upstream rightsholders.
