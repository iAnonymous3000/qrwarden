# Reproducible builds

Release builds use Node.js 24.18.0 and npm 11.16.0 inside `node:24.18.0-bookworm-slim` for `linux/amd64`, pinned to manifest digest `sha256:d45d78e7929b46875bbd4e29bea672d5bc48186c6c3588306521c815e78352d6`.

The exact signed release commit must be a clean, protected-main, signed 40-character commit. Version metadata, changelog, tag candidate, About metadata, manifest metadata, and release marker must agree. Each build sets:

```sh
export QRWARDEN_COMMIT="$(git rev-parse HEAD)"
export SOURCE_DATE_EPOCH="$(git show -s --format=%ct HEAD)"
export TZ=UTC LC_ALL=C LANG=C
umask 022
npm ci --ignore-scripts=false --strict-allow-scripts --cache <empty-job-local-directory>
npm run build
```

The committed `.npmrc` defaults to `ignore-scripts=true` and `strict-allow-scripts=true`, so an unqualified install skips lifecycle scripts and any deliberate scripts-on override remains fail-closed. Release builds retain the explicit strict flag for review visibility, use npm 11.16.0's native exact `allowScripts` policy, and exercise approved, denied, and unreviewed synthetic hooks before installing the release graph.

For ordinary CI, both jobs build the checked-out revision. The validation job records the SHA-256 of the sorted file manifest, including `_headers` and the public files under `.well-known/`. The browser job regenerates that manifest after its tests and requires an identical digest. Its **Verify Pages manifest** step includes the expected digest in the step name. The [Pages build](docs/DEPLOY_CLOUDFLARE.md#current-pages-project) checks that this step passed and that its own output matches. To compare your own clean build of the same commit with the **Record the verified distribution** step, run:

```sh
node scripts/release/generate-dist-files-manifest.mjs --output release-output/dist.sha256
shasum -a 256 release-output/dist.sha256
```

The CI browser job runs on `linux/amd64` in the exact Playwright v1.66.1 Noble image pinned to manifest digest `sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199`; a repository contract checks that image reference and platform, the installed package graph and browser registry, and the expected browser artifact directories before tests start. This pins the browser-test userspace input, not the runner host, kernel, hypervisor, or hardware, and therefore is browser evidence rather than whole-host bit reproducibility. Local developers may continue to install the exact package-selected revisions with `npx playwright install chromium firefox webkit`.

The image and its Playwright browser executables are test-runner inputs, not release inputs: they are never copied into `dist/`, the release archives, the SBOM, or the attested seven-file candidate. They remain outside the byte-reproducible release boundary.

Builds contain no current time, random identifier, locale ordering, host/user/runner name, temporary or absolute path, production source map, or environment noise. Content hashes and chunk order are deterministic. Generated SBOM, license report, changelog, archives, and manifests follow the normalized formats in `RELEASE.md`.

Run two builds in separate clean workspaces, containers, caches, and jobs. Require byte-identical dist trees and unsigned release artifacts. On mismatch, stop without signing or deployment and retain diffoscope diagnostics as private CI evidence.

`npm run verify:reproducible` is the fast local guard: it performs two complete production builds and byte-compares the closed dist trees. It does not replace the independent-workspace, independent-cache, digest-pinned container gate above.

The app version comes from `package.json`. Validation checks both lockfile entries and the web manifest. The decoder identity also covers its source inputs, build configuration and lockfile. The precached notices are regenerated from the runtime packages, pinned data and first-party license and checked against the release marker.

Source archives contain exactly the Git-tracked release files under `qrwarden-X.Y.Z/` using the normalized POSIX tar format. Distribution archives contain the verified output under `qrwarden-X.Y.Z-dist/` in a limited ustar format. Both require bytewise order, UID/GID 0, empty owner/group, normalized modes, `SOURCE_DATE_EPOCH`, GNU tar and `gzip -n -9`. Reject traversal, absolute paths, duplicates, normalization collisions, symlinks, hard links and special files.

The validation job computes a SHA-256 over the complete dist-files manifest, including `dist/_headers`. The browser job independently rebuilds and compares the same manifest after testing. Use the successful `Verify Pages manifest` step for the exact main push attempt as the reference. Two identical replicas alone cannot establish that the tested files were packaged. Check the manifest digest and the archived files before accepting the result.

For a release, two dependency-free checkouts reconstruct the normalized source archive directly from Git, before the build and again at final approval. A separate job checks the replica bytes before either attestation job starts. Confirm the final archive manifest SHA-256 independently and retain it with the [release evidence](RELEASE.md#candidate-gate) outside the downloaded set.
