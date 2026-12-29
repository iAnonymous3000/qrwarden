# Dependencies and provenance

All package versions are exact pins. The reviewed `package-lock.json` is the normative package-integrity graph. The committed `.npmrc` makes plain installs skip lifecycle scripts and persists strict enforcement for any scripts-on override; `npm ci --ignore-scripts=false --strict-allow-scripts` is the only CI/release installation path and uses npm 11.16.0's native policy to enable only the exact hooks classified by `allowScripts`.

| Component | Version | License | Source |
|---|---:|---|---|
| Node.js | 24.18.0 | MIT | https://github.com/nodejs/node |
| npm | 11.16.0 | Artistic-2.0 | https://github.com/npm/cli |
| Preact | 10.29.7 | MIT | https://github.com/preactjs/preact |
| TypeScript | 6.0.3 | Apache-2.0 | https://github.com/microsoft/TypeScript |
| Vite | 8.4.6 | MIT | https://github.com/vitejs/vite |
| Vitest | 5.1.2 | MIT | https://github.com/vitest-dev/vitest |
| @playwright/test | 1.66.1 | Apache-2.0 | https://github.com/microsoft/playwright |
| @types/node | 24.19.5 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped |
| ESLint | 10.17.0 | MIT | https://github.com/eslint/eslint |
| typescript-eslint | 8.77.0 | MIT | https://github.com/typescript-eslint/typescript-eslint |
| workbox-precaching | 7.4.1 | MIT | https://github.com/googlechrome/workbox |
| workbox-routing | 7.4.1 | MIT | https://github.com/googlechrome/workbox |
| zxing-wasm | 3.1.9 | MIT | https://github.com/Sec-ant/zxing-wasm |
| Wrangler | 4.177.0 | MIT OR Apache-2.0 | https://github.com/cloudflare/workers-sdk |
| @cyclonedx/cyclonedx-npm | 7.0.1 | Apache-2.0 | https://github.com/CycloneDX/cyclonedx-node-npm |
| @cyclonedx/cyclonedx-library | 10.5.1 | Apache-2.0 | https://github.com/CycloneDX/cyclonedx-javascript-library |
| ajv | 8.21.0 | MIT | https://github.com/ajv-validator/ajv |
| ajv-formats | 3.0.1 | MIT | https://github.com/ajv-validator/ajv-formats |
| ajv-formats-draft2019 | 1.6.1 | MIT | https://github.com/luzlab/ajv-formats-draft2019 |
| spdx-expression-parse | 4.0.0 | MIT | https://github.com/jslicense/spdx-expression-parse.js |
| spdx-license-ids | 3.0.24 | CC0-1.0 | https://github.com/jslicense/spdx-license-ids |
| spdx-exceptions | 2.5.0 | CC-BY-3.0 | https://github.com/kemitchell/spdx-exceptions.json |
| axe-core | 4.14.1 | MPL-2.0 | https://github.com/dequelabs/axe-core |
| @axe-core/playwright | 4.14.1 | MPL-2.0 | https://github.com/dequelabs/axe-core-npm |
| Minisign | 0.12 | ISC | https://github.com/jedisct1/minisign |

## Decoder provenance

- [zxing-wasm 3.1.9](https://github.com/Sec-ant/zxing-wasm/tree/2c002980a06a7159f30965837ad8fe91ce060101) at `2c002980a06a7159f30965837ad8fe91ce060101`. The [npm provenance](https://registry.npmjs.org/-/npm/v1/attestations/zxing-wasm@3.1.9) links that revision to the locked tarball.
- [ZXing-C++ 3.2.2](https://github.com/zxing-cpp/zxing-cpp/tree/16f1d281f280700abb73ea14b16f6af197a98a09) submodule at `16f1d281f280700abb73ea14b16f6af197a98a09`
- The upstream [release workflow](https://github.com/Sec-ant/zxing-wasm/blob/2c002980a06a7159f30965837ad8fe91ce060101/.github/workflows/release.yml) runs on `ubuntu-latest`. Its [setup action](https://github.com/Sec-ant/zxing-wasm/blob/2c002980a06a7159f30965837ad8fe91ce060101/.github/actions/setup/action.yml) selects Emscripten 7.0.4. QRWarden consumes the published binary and does not reproduce that compiler environment.
- upstream reader WASM SHA-256: `98354cd653ca45dd875673c34ab4b0e995672f3eda758d6ab79a1ed8b77811f1`

The CycloneDX dependency graph connects the npm wrapper to the exact `zxing_reader.wasm` file and then to the source inputs of the [reader target](https://github.com/Sec-ant/zxing-wasm/blob/2c002980a06a7159f30965837ad8fe91ce060101/src/cpp/CMakeLists.txt). The source records follow the upstream build configuration. Only the published binary has a verified artifact hash. The graph makes no claim that every compiled function is reachable through QRWarden.

| Native input | Reviewed source | License used |
|---|---|---|
| ZXing-C++ 3.2.2 | [Reader configuration and vendored libraries](https://github.com/zxing-cpp/zxing-cpp/blob/16f1d281f280700abb73ea14b16f6af197a98a09/core/CMakeLists.txt#L513-L535) | Apache-2.0 |
| libzueci 1.0.1 | [Version in ZXing-C++](https://github.com/zxing-cpp/zxing-cpp/blob/16f1d281f280700abb73ea14b16f6af197a98a09/core/src/libzueci/zueci.h#L11) | BSD-3-Clause, with additional UTF-8 decoder notice |
| librscpp | [Header-only library](https://github.com/zxing-cpp/zxing-cpp/blob/16f1d281f280700abb73ea14b16f6af197a98a09/core/src/ReedSolomon.cpp#L8-L9) identified by the enclosing Git revision | Apache-2.0 |
| stb_image 2.32 | [CMake fetch revision](https://github.com/zxing-cpp/zxing-cpp/blob/16f1d281f280700abb73ea14b16f6af197a98a09/zxing.cmake#L17-L25) and [corresponding header](https://github.com/nothings/stb/blob/9f755b604db3492df2cbeb39bf84b81e3e3932e3/stb_image.h) | MIT |
| Emscripten 7.0.4 runtime | [SDK release mapping](https://github.com/emscripten-core/emsdk/blob/7.0.4/emscripten-releases-tags.json) and [toolchain revision](https://chromium.googlesource.com/emscripten-releases/+/ab1a3ed05d0a9121828449ac081d2b918b96756b/DEPS) | MIT |
| musl 1.2.6 | [Vendored version](https://github.com/emscripten-core/emscripten/blob/77bd61788958e87dc61248b1b6675294bcc46290/system/lib/libc/musl/VERSION). The reader explicitly links its scalar `memset`. | MIT |

Keep decoder upgrades in isolated, security-reviewed changes. Verify the registry signature and provenance with `npm audit signatures` in an isolated install. Compare the attested SHA-512 and Git revision with the lockfile and release source. Check the submodule, upstream compiler settings, library selection, versions and terms. Update the [reader inventory](scripts/release/reader-inventory.mjs), [notices](release/reader-NOTICE.txt) and [independent test expectations](tests/release/reader-inventory.test.ts) together.

The metadata gate pins the npm tarball URL, version and SHA-512. The build verifies both input and emitted WASM bytes. Screening and offline signature checks require the reviewed graph and exactly one matching WASM file in the archive manifest. Verify a retained earlier release with its own trusted source revision so the expected reader pins match that release.

### Rebuild the reader from source

The [reader comparison](.github/workflows/reader.yml) runs on pull requests
that change its inputs and can be dispatched manually. Before signing,
run it on the exact candidate and retain the run link, commit, tool versions
and output digest. It has no publishing role. Normal app builds still use
the checked npm binary.

To repeat the comparison on an isolated Linux x86-64 machine without
credentials, use the project's Node version, Git, curl, tar with xz,
Python 3.10 or newer, CMake 3.19 or newer and Make. From the reviewed
checkout run `node scripts/release/rebuild-reader.mjs`. It fetches three
pinned Git revisions and about 308 MB for the compiler. It verifies the
[SDK archive digest](https://github.com/emscripten-core/emsdk/blob/99d0465494c73df3359db63d2205aefadf8eccfd/bazel/revisions.bzl#L5-L12),
checks the submodule and compiler revisions, builds only the reader with
the upstream CMake configuration and compares its SHA-256 with the same
pin used by the app. It removes the temporary checkout on exit.

Use Linux for the byte comparison. On macOS arm64 the same source and SDK
release produced one different byte in a floating-point constant. The
[detector's lower angle threshold](https://github.com/zxing-cpp/zxing-cpp/blob/16f1d281f280700abb73ea14b16f6af197a98a09/core/src/qrcode/QRDetector.cpp#L131-L132)
compiled to `0xbfdffffffffffffd` there, while the published binary contains
`0xbfdffffffffffffc`. The SDK is labeled 7.0.4 even though its pinned
[compiler source](https://github.com/emscripten-core/emscripten/blob/77bd61788958e87dc61248b1b6675294bcc46290/emscripten-version.txt)
reports `7.0.2-git`. Keep the hash check exact. Investigate any difference
on the reference platform before accepting a new binary.

The root `allowScripts` policy permits installation hooks only for the locked esbuild and workerd binaries. It denies the optional `fsevents@2.3.3` hook. Our SBOM uses CycloneDX 1.6 JSON. We install the three Ajv peers explicitly for validation and omit the unused XML tools and their native build hook. Every registry package in `package-lock.json` carries its resolved URL and integrity digest, and CI/release installation enables strict script enforcement so a newly introduced or upgraded lifecycle-script package fails before dependency installation until it is reviewed and explicitly classified. `npm run validate:install-policy` uses a packed local marker fixture to prove that unreviewed hooks fail before installation, approved hooks run, and denied hooks remain skipped under the pinned runtime.

Some exact npm artifacts, especially platform-native optional packages, declare a valid SPDX license but publish no package-root `LICENSE*`, `COPYING*`, or `NOTICE*` file. `release/license-overrides.json` enumerates those exact purls and uses empty selected-text lists only for that verified absence. The release generator still rejects an unlisted omission, a stale non-optional override, a checker/package identity mismatch, and any incompatible or unreviewed SPDX expression; optional platform overrides must resolve to an exact package-lock entry.

## Browser-test runtime

`release/playwright-runtime.json` is the reviewed CI browser contract. It binds the exact `@playwright/test`, `playwright`, and `playwright-core` versions to the Playwright Noble image's manifest digest, `linux/amd64`, `/ms-playwright`, and the Chromium, headless-shell, Firefox, WebKit, and FFmpeg revisions. CI rejects stale or missing installed revision directories before running browser tests and does not download browsers or OS packages at job runtime. A Playwright update must move the package and lockfile pins, runtime manifest, matching image tag and digest, browser revisions, workflow projection, and full browser evidence together in one reviewed change.

## Data provenance

| Data | License or terms | Required source and scope | Current implementation state |
|---|---|---|---|
| Public Suffix List | MPL-2.0 | publicsuffix/list, ICANN and private sections, source commit and retrieval date | Complete ICANN/private snapshot generated from the hash-verified source pinned at `fb7b2f6c14cfb03225337305b59adbc9a0fadc1e`; exact, wildcard, and exception rules retain their section |
| IANA IPv4 special-purpose registry | CC0-1.0 under the joint IANA/IETF registry-data statement | IANA registry XML/CSV, source update/retrieval date | Complete 2026-12-08 special-purpose snapshot plus the official address-space multicast coverage, generated from hash-verified raw inputs |
| IANA IPv6 special-purpose registry | CC0-1.0 under the joint IANA/IETF registry-data statement | IANA registry XML/CSV, source update/retrieval date | Complete 2025-10-09 special-purpose snapshot plus the official address-space multicast coverage, generated from hash-verified raw inputs |
| IANA Special-Use Domain Names | CC0-1.0 | [Registry CSV](https://www.iana.org/assignments/special-use-domain-names/special-use-domain.csv) and [provenance](data-src/iana/special-use-provenance.json) | All 43 entries and their subdomains, including `9.3.3.3.3.eth-addr.arpa` and the deprecated `eap-noob.arpa`. The CSV was last modified on 2026-12-10 and captured on 2026-12-27 UTC. |
| Private-use `.internal` | Project policy | [ICANN Board reservation of 2024-07-29](https://www.icann.org/en/board-activities-and-meetings/materials/approved-resolutions-special-meeting-of-the-icann-board-29-07-2024-en) | The analyzer requires review for this suffix and its subdomains independently of the IANA registry. |
| Link shorteners | Project policy | [Pinned list](data-src/qrwarden/link-shorteners.txt) and [review evidence](data-src/qrwarden/REVIEW.md) | 23 services. We reviewed 22 on 2026-12-27 UTC and added `forms.gle` on 2026-12-29 UTC. Historical use warrants a notice even when the current redirect behavior is unknown. |
| Shared publishing hosts | Project policy | [Pinned hosts](data-src/qrwarden/publishing-hosts.txt) and [review evidence](data-src/qrwarden/REVIEW.md#shared-publishing-hosts) | Four hosts reviewed on 2026-12-29 UTC. Host and subdomain matches provide context only. Both lists use the earlier review date for freshness checks. |
| Unicode UTS 46 | Unicode-3.0 | unicode.org IDNA data, exact Unicode version and hashes | Complete Unicode 17.0.0 nontransitional profile: pinned mapping and normalization, STD3, ContextJ, RFC 5893 Bidi, Punycode, and DNS-length validation generated from hash-verified sources |
| Unicode UTS 39 | Unicode-3.0 | unicode.org security data for Highly Restrictive scripts/confusables, exact version and hashes | Complete Unicode 17.0.0 data for the General Security Profile, augmented `Script_Extensions`, Highly Restrictive host evaluation, confusable prototypes, default ignorables, and LTR bidi skeleton processing |
| QR ECI allowlist | Project policy | QRWarden decoder policy: assignments 3, 20, and 26 only | Implemented and covered by focused decoder tests |

Run `npm run data:generate` to rebuild the offline analyzer modules. `npm run validate:data` checks input hashes, provenance, release-status parity and generated bytes without changing the checkout. The release SBOM and license report include the Public Suffix List, IANA IP registries, IANA domain registry and Unicode as separate third-party components. The app never refreshes these inputs at runtime.

Refresh the PSL and IANA inputs for every minor release. The 90-day release window covers each capture independently and also applies to the joint review of shorteners and publishing hosts. `npm run check:data-freshness` warns with 21 days remaining. Preserve the IANA CSV line endings when comparing raw bytes. Check each link service against documentation, record supporting links and the review date in `data-src/qrwarden/REVIEW.md` and update the list and review hashes in `data-src/qrwarden/provenance.json`. Update `release/data-status.json` together with provenance, regenerate, and review differences in classification, tests and release metadata.

### Unicode profile changes

The pinned profile uses 18 Unicode 17.0.0 inputs, UTS 39 revision 32 and UTS 46 revision 35. Its aggregate source-set SHA-256 is `0b98ba743b2ad8b628ca0366802653154ecd7f528125641dadec73f6b0b4aa35`. Rechecking those files confirms the selected profile. At each review, check for newer releases and assess changes to hostname mapping, normalization, bidirectional text, identifiers and confusables.

Handle a move to Unicode 18 or later in a separate reviewed data change. Update all source and test inputs, standards revisions, license notices and SBOM expectations together. Compare old and proposed analyzer decisions on the URL corpus, run the official conformance suites and browser tests, and review any change to opening eligibility before adopting the profile.

## Build dependency review

The 2026-12-27 review traced the development advisories to three toolchains. QRWarden uses Vite’s automatic Preact JSX transform without a prerender plugin. The distribution finalizer takes precache entries directly from the artifact contract and injects their digests into the Workbox runtime. It checks the size limits before injection. The distribution verifier recomputes the hashes from the emitted files.

The license report runs the pinned npm client’s offline `query` command against the installed tree, reconciles each location, source URL, version and license with the lockfile, and rejects missing required packages. Identical copies share one package URL. The report still checks installed package metadata, SPDX expressions, license and notice files and the reviewed exceptions. Run `npm audit` on the complete lockfile as well as `npm audit --omit=dev` when reviewing an update.

Both CI audits block high-severity advisories. On 2026-12-27 UTC the production and complete audits both returned zero advisories on the revised lockfile. On macOS, `npm audit signatures` verified registry signatures for all 215 installed packages and attestations for 98. The decoded, verified SLSA statement for `zxing-wasm@3.1.9` matched the pinned source commit and SHA-512. Repeat verification on the release platform and after dependency changes.

## TypeScript compatibility

`typescript-eslint@8.77.0` supports TypeScript `>=4.8.4 <6.1.0`, so the implementation pins `typescript@6.0.3`. A clean install must resolve these peers without overrides or legacy peer resolution.

## Update procedure

Open one reviewed pull request per dependency or coherent data update. Update the exact pin and lock integrity, upstream provenance, licenses/notices, SBOM fixtures, decoder hash/toolchain where applicable, corpus/security results, browser compatibility evidence, and reproducibility snapshot. Never renovate during a release build.

### The dependency roster is pinned in two places

`scripts/validate-release-metadata.mjs` holds its own copy of the complete runtime and development dependency roster and compares it to `package.json`. That duplication is the mechanism, not an oversight: a check that read the roster from the file it is checking would pass unconditionally. It means every dependency change is a deliberate two-file edit, and the second edit is visible in the diff for review.

A bump that touches only `package.json` fails CI with:

```
release metadata: development dependency pins differs from the locked contract
```

To accept a dependency update:

1. Change the exact pin in `package.json`.
2. Mirror the identical pin into `expectedDependencies` or `expectedDevDependencies` in `scripts/validate-release-metadata.mjs`, and update the version recorded in the table above.
3. Regenerate the lockfile on the pinned toolchain (Node 24.18.0, npm 11.16.0) so the root `dependencies`/`devDependencies` blocks match; the validator compares those too.
4. Reconcile install-script approvals. The validator compares `allowScripts` against every lockfile entry carrying `hasInstallScript`, so an entry must be added when a package starts running one, updated when an approved package changes version, and **removed when it stops running one** — an approval for a package that no longer has a hook fails the same check as a missing one. Update `package.json`'s `allowScripts` and the validator's copy together.
5. Run `npm run validate`.

Dependabot cannot perform steps 2 through 4, so **every Dependabot pull request is red by construction**. Treat those pull requests as notifications that a pin has moved, then apply the update by hand as above and close the automated one.
