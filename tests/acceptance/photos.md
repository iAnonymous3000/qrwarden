# High-resolution photo acceptance

Run on a quiet machine with the pinned runtime, dependencies and Playwright
browsers installed. Use a fresh production build of the revision under test.
The benchmark serves the existing `dist` and will never rebuild it. Keep
other builds, browser suites and the endurance run stopped until it finishes.

```sh
npm run build
node_modules/.bin/playwright test --config tests/acceptance/photos.config.ts
```

Use `--project=chromium`, `--project=firefox` or `--project=webkit` to repeat one
engine. To change the loopback port, set `QRWARDEN_ACCEPTANCE_PORT` (default
4174). To check a release candidate, set `QRWARDEN_COMMIT` to its full commit
before building and keep it set for the test. Local builds may use a zero
development revision. Record the checkout revision alongside those results.

The three engines run serially. Each starts an isolated headless browser,
loads the production app and its service worker, waits for offline readiness
and then shuts down that origin’s loopback server. The test inherits the application's trusted script URL
and named worker options from the startup check. Each photo gets a fresh
release decoder with its real identity check and a five-second initial
deadline. A valid first detection that needs another pass can extend the
budget once, allowing up to five seconds for that pass and eight seconds
total. The first reading stays in the worker until verification finishes.
On timeout the app offers a new scan without revealing a partial result.
The test drives the worker directly. The ordinary browser suite exercises
the file picker, error recovery and code chooser end to end.

The fixtures are synthetic and described in [encoding.md](../corpus/encoding.md).
The expected sequence is

1. A rotated 12 MP JPEG yields two codes after passes of 1536 × 2048 and
   3024 × 4032 pixels.
2. A 24 MP JPEG fails the pixel check before the first bitmap allocation.
3. A 16 MP JPEG with orientation zero yields one code after passes of
   2048 × 1536 and 4096 × 3072 pixels. This verifies recovery in the same
   offline page after rejection.

## Before raising the pixel ceiling

Keep the 16,777,216-pixel intake limit until device measurements justify a
change. A 5712 × 4284 JPEG can need about 93 MiB for a single RGBA bitmap
before the canvas, pixel readback and decoder. A small output canvas does
not limit the browser's source allocation. The HTML [bitmap
algorithm](https://html.spec.whatwg.org/multipage/imagebitmap-and-animations.html#dom-createimagebitmap)
specifies scaling of the output, and [WebCodecs requested
dimensions](https://www.w3.org/TR/webcodecs/#dom-imagedecoderinit-desiredwidth)
are best effort.

Follow the [physical photo checks](../../docs/RELEASE_ACCEPTANCE.md#physical-photo-checks)
on the exact candidate. Include an actual default-resolution phone photo
of a synthetic code and a cropped copy with a clear border. Record the
dimensions and format that the picker delivers, including any conversion,
and check the re-selection path after a refusal. Keep scan contents,
filenames, EXIF and photos out of the record.

Evaluate any larger limit in a separate test build. Compare it with the
current build on the same devices, including the oldest supported phones.
Measure peak process memory where available, time to result, correctness
and unexpected reloads during repeated upright and rotated imports.
Try backgrounding during the second pass, then scan an ordinary image.
Retain the current limit if the result is wrong, recovery fails, the
browser evicts the page, device memory evidence is missing or a
supported browser cannot enforce the intended bounds.

## Reading the measurements

Each invocation writes one `measurements.json` per engine under
`.cache/qrwarden/photo-results/<run-id>/`. No paths, payloads, pixels,
process IDs or application messages are saved in the measurements. The only
strings identify the public release, engine and engine version. Screenshots,
videos, traces and retries are disabled.

* `elapsedMs` is page-side wall time from sending the prepared file through
  the worker reply. Worker startup and test file preparation are excluded.
  The test page independently enforces the same deadlines as the client
  while the worker enforces its own. A timeout fails the test and may
  leave no pass measurements.
* `checkingAtMs` records when the worker announced a second pass after
  finding a code. A null value means no such announcement. `deadlineMs`
  records the effective budget from request start. These desktop fixtures
  must still finish within the original five-second performance target.
* A test-only observer installed after worker readiness records times at
  bitmap creation, pixel readback and sending the reply. `started` counts
  bitmap calls. `rasterMs` runs through readback. `remainderMs` runs until
  the next bitmap call or the final reply, including decoding, cleanup,
  validation and any merging. `totalMs` is their sum. These are elapsed
  times, subject to browser timer precision and instrumentation overhead.
* `supported` counts text detections. A value of −1 means an unexpected
  outcome. `tooLarge` and `expired` are zero or one. A pass requires the
  expected dimensions and results within the deadline and zero observed
  external requests.
* On macOS and Linux, `rss` uses numeric-only `ps` output to sample total
  resident KiB in the isolated browser process tree. `baselineKiB` is one
  reading after worker readiness. `peakKiB` is the largest observation
  during the test request, including the page-side file preparation.
  `samples` excludes the baseline. A null value means the measurement was
  unavailable, including when a rejection finishes before the first tick.
  Keep the sandbox intact if process statistics are unavailable.
* Sampling targets 100 ms intervals and skips overlapping polls. It can
  miss short peaks, count shared pages more than once and omit processes
  outside the tree. RSS includes the browser and page. It cannot establish
  worker-only memory, a device memory limit or real-phone performance.
  Repeat under comparable load and retain every run, including failures.
