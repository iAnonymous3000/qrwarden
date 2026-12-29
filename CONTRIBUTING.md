# Contributing to QRWarden

QRWarden is a security- and privacy-sensitive project in a pre-release state. Contributions are welcome, but the bar is deliberately high: the build is fail-closed, most contracts are hash-pinned, and reviews prioritize correctness and honesty over feature velocity. Read this document before opening a pull request.

Suspected vulnerabilities are never reported in issues, discussions, or pull requests. Follow the private-reporting process in [SECURITY.md](SECURITY.md).

## Toolchain

The toolchain is pinned exactly: Node.js **24.18.0** and npm **11.16.0**. The committed `.npmrc` sets `engine-strict=true`, so `npm ci` fails on any other Node or npm version — this is intentional, not a compatibility bug to work around.

Local validation also needs Git with SSH commit signing and OpenSSH
`ssh-keygen -Y`. Tests generate temporary keys in disposable repositories
and leave your signing configuration alone.

With nvm (reads the committed `.nvmrc`):

```sh
nvm install 24.18.0
nvm use
```

With fnm:

```sh
fnm install 24.18.0
fnm use
```

Then install the pinned npm, matching what CI does:

```sh
npm install --global --ignore-scripts npm@11.16.0
```

## Quick start

```sh
npm ci --ignore-scripts=false --strict-allow-scripts
npm run dev
```

The committed `.npmrc` makes plain installs skip lifecycle scripts and keeps strict allowlist enforcement enabled if scripts are deliberately turned back on. The pinned npm 11.16.0 runtime natively reads the exact reviewed `allowScripts` entries in `package.json`; the explicit flags above fail closed on an unclassified hook. Run `npm run validate:install-policy` to exercise approved, denied, and unreviewed synthetic hooks. Do not install with different flags and do not add overrides to make an install pass.

## Validation ladder

Run these before opening a pull request, cheapest first:

```sh
npm run lint          # eslint --max-warnings=0 plus scripts/lint-source.mjs
npm run typecheck     # tsc -b across app, worker, and node configs
npm run test          # vitest unit and integration suites
npm run validate      # everything above plus runtime, data, constants,
                      # metadata, workflow, and release-fixture checks
```

If you set `PLAYWRIGHT_BROWSERS_PATH` to an isolated directory, install the three browsers there **before** running `npm run validate`. That check verifies the installed browser artifacts when the variable is set. Let installation finish first.

For changes that touch build output or runtime behavior, also run the production checks below. Start from a clean local commit and refresh the revision after each commit.

```sh
npx playwright install chromium firefox webkit   # one-time browser download
export QRWARDEN_COMMIT="$(git rev-parse HEAD)"
npm run build
npm run verify:reproducible
npm run test:browser
```

`npm run test:browser` fails until the Playwright browsers are installed; the `npx playwright install` step is required once per machine (and after Playwright version bumps). CI instead runs these tests in the exact Playwright v1.66.1 Noble `linux/amd64` image pinned by digest and validates its expected installed revisions before testing. The local downloads and the CI image are test inputs, not shipped release bytes.

For the long offline camera and image check, run `npm run test:endurance` separately. See [release acceptance](docs/RELEASE_ACCEPTANCE.md) for the recorded evidence and its limits. After editing `assets/icon-source.svg`, run `node scripts/render-maskable-icon.mjs` with the pinned Chromium installed and check the generated PNG. The manifest test measures the opaque background and safe circle in the served icon.

Run the [photo benchmark](tests/acceptance/photos.md) on a quiet machine.

### Reproduce a CI browser job

CI divides the production browser suite into four [Playwright shards](https://playwright.dev/docs/test-sharding) to finish within the Pages deployment window. The first three run in parallel after source validation. The required `browser` job checks that all three passed, then runs the fourth. Each runner uses two workers, builds the same revision and compares its own manifest with the validated digest. Each retains its own evidence. The weekly or manual camera comparison runs only in the fourth job.

Use `npm run test:browser -- --shard=2/4` to reproduce `browser-part-2`. Omit the shard option to run the entire suite locally. Always rerun the entire CI workflow when a new attempt is needed so every job has the same attempt number.

### Compare WebKit camera starts

Every week, CI compares a plain video player, a player with a decoder working on blank pixels, and the full scanner. It runs each workload with one worker, then with two workers as in the ordinary browser suite. Each trial uses a fresh browser context with a moving canvas stream. The scanner must display motion before the test presents a code. To repeat both comparisons, select the comparison option when manually running CI or run these commands in sequence on a quiet machine.

```sh
QRWARDEN_CAMERA_COMPARISON=1 npm run test:browser -- tests/browser/camera-comparison.stream.spec.ts \
  --project=webkit --project=ios --workers=1 --repeat-each=100 --retries=0 \
  --output=test-results/comparison
QRWARDEN_CAMERA_COMPARISON=2 npm run test:browser -- tests/browser/camera-comparison.stream.spec.ts \
  --project=webkit --project=ios --workers=2 --repeat-each=100 --retries=0 \
  --output=test-results/comparison-parallel
```

Keep `camera-preview.json` from each output directory. Compare runs on the same platform under similar load. Each comparison requires 600 complete trials. Both WebKit profiles, desktop and emulated iOS, must have 100 distinct starts for each workload. Missing, duplicate, skipped, failed or retried trials invalidate the comparison. In the two-worker run, at least 90 of 100 scanner tests in each profile must overlap another test of that profile on the other worker. This checks concurrent test execution. The camera streams themselves can start at different times.

Each initial stall counts even if Resume works. Exhausting both recovery attempts fails the test. The two player workloads help diagnose stalls and stay out of the scanner totals. For each profile and workload with at least 24 starts, fewer than 75% ready on the first try fails the run. Either scanner limit in the table also fails its comparison.

| Workers | Initial stalls in either profile | Initial stalls across both profiles |
|---|---|---|
| One | 13 or more of 100 | 19 or more of 200 |
| Two | 26 or more of 100 | 44 or more of 200 |

Before sharding, ordinary Linux CI requires `stream.spec.ts` in both WebKit profiles. Each shard running those tests records `test-results/camera-preview.json`. Each profile needs six complete initial previews from five tests, including one deliberate resume. Test retries and recovery attempts stay separate. A profile fails with **five or more initial stalls in six starts**, even if all recovered. The profiles can run on different machines. This small sample catches severe regressions in either one.

The following sensitivity estimates cover the **initial scanner stall thresholds only**. They exclude control results, exhausted recoveries and other test failures. Model the two profiles as independent binomial counts of 100 scanner starts and sum the probabilities where either limit is reached. At a 4% stall probability the serial thresholds trigger about 0.075% of the time. At 15% they trigger 99.2% of the time.

Three ordinary two-worker samples saw five stalls in 36 starts. Using 15% as a provisional scenario, the two-worker comparison retains the 75% floor and uses the lowest combined limit that keeps the modeled trigger probability under 1% (0.935%). At 25% it rises to 86.9%. The six-start rule alone triggers about 0.04% of the time per profile at 15%. Real starts can be correlated, and ordinary tests mix workloads differently. Recheck these assumptions as two-worker data accumulates. [Physical Safari checks](docs/RELEASE_ACCEPTANCE.md#independent-checks) remain separate.

`scripts/lint-source.mjs` enforces project-specific bans in `src/` and `decoder-worker/`: `innerHTML`-style sinks, inline `style` attributes and Preact style props, console output, `window.open`, dynamic `href`/`src` attribute bindings, and `javascript:` URLs. These are not style preferences; do not add suppressions.

## Repository layout

| Path | Purpose |
|---|---|
| `src/app/`, `src/action/` | [Scan ownership, updates and actions](docs/SCAN_LIFECYCLE.md) |
| `src/analyzer/` | Offline URL/payload analysis: IDNA, Unicode security, public-suffix, IP, and link-shortener evidence |
| `src/copy/` | English interface text and signal explanations (hash-pinned, see below) |
| `src/render/` | Preact views, presentation of site identity, copy formatting and theme |
| `src/sw/` | Service worker, activation commit, and page client for verified offline use |
| `src/camera/`, `src/decoder/`, `src/image/` | Camera control, decoder worker client and bounded image intake |
| `decoder-worker/` | The disposable same-origin decode worker: input limits, ECI policy, symbology profiles |
| `scripts/` | Build, data-generation, lint, and fail-closed release/verification tooling |
| `tests/` | `unit/`, `integration/`, `browser/` (Playwright), `release/` (pinned release contracts), and the decode `corpus/` |

## Changing user-facing copy

App copy is deliberately hash-pinned by `tests/unit/copy-contract.test.ts` so that no string reaches users without review. A copy change is never a one-file edit:

1. Update `src/copy/index.ts` and review the wording in the app. All interface text is in US English. Preserve the original language and spelling of decoded values.
2. If you add a function-valued key (parameterized copy), add an explicit `case` for it in the `materialize()` switch in `tests/unit/copy-contract.test.ts` with representative snapshot inputs. Unknown function keys throw on purpose.
3. Review the actual source and rendered wording against the prior revision, including parameterized messages. Run `npm run test -- copy-contract`. It reports the first changed hash or count and does not print the text. After review, update each affected value and rerun the test to reach the next check. The pinned values are
   - `SOURCE_SHA256` — SHA-256 of `src/copy/index.ts`
   - `COPY_KEY_COUNT` — the number of top-level keys
   - `RUNTIME_CONTRACT_SHA256` — the hash of the fully rendered snapshot
4. Re-run `npm run test -- copy-contract` and confirm it passes.

Re-pinning hashes without reviewing the rendered diff defeats the contract and will be rejected in review.

## Reviewing the built HTML

After a shell, CSP or bundler change, compare the complete generated `dist/index.html` and `dist/404.html` with the last reviewed build. Inspect the startup recovery link, policy placement and every resource reference. The error page must stay inert on any path.

In `scripts/verify-dist.mjs` the index check requires the exact module and stylesheet tags for the two emitted entry files. Its SHA-256 input is the UTF-8 document with that one pair of tags replaced by a single NUL byte, preserving their position. The error page uses its complete bytes. Update a pin only after reviewing the corresponding diff. Keep the release fixture in `tests/release/csp-contract.test.ts` aligned and run `npm run validate` and `npm run build`.

## Security-sensitive expectations

- **Fail closed.** Verification scripts reject rather than warn. Do not convert a hard failure into a warning or a default.
- **Pinned strings live in reviewed contracts.** Exact CSP policies live authoritatively in `release/artifact-contract.json`; generation and verification consume that contract, while `tests/release/fixtures/_headers` deliberately mirrors it as an independent review pin. Other headers, artifact lists, and similar expectations may still be duplicated across scripts, docs, and `tests/release/`. When you change a pinned value, grep for projections and fixtures, update them consistently, and prove it with `npm run validate` and `npm run build`.
- **No new dependencies without review.** Dependencies are exact pins with a reviewed lifecycle-script allowlist. A dependency addition or update is its own pull request following the procedure in [DEPENDENCIES.md](DEPENDENCIES.md), including provenance, license, SBOM fixture, and lockfile-integrity updates. Never bundle a dependency change into a feature change.
- **No egress, no telemetry.** Inspection must not fetch decoded destinations or anything derived from them, and the app must not gain analytics, logging of decoded content, or external assets. See [PRIVACY.md](PRIVACY.md) and [THREAT_MODEL.md](THREAT_MODEL.md) for the boundaries a change must not cross.
- **Docs never overclaim.** Prose in this repository is honest and specific. Do not describe planned behavior as existing, and do not label destinations or the project itself "safe" or "verified".
- **Vulnerabilities go to private reporting.** [SECURITY.md](SECURITY.md) is the only channel. Never open an issue or pull request describing a suspected vulnerability.

## Pull requests

Use the pull-request template: describe the change, list the verification commands you actually ran, and complete the checklist. Use synthetic test data only — no real QR payloads, credentials, or personal data. Contributions are licensed under AGPL-3.0-or-later like the rest of the original code. Community expectations are set by the [code of conduct](CODE_OF_CONDUCT.md).
