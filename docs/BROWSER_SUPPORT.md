# Browser support

## Minimum supported engines

The Vite build target is `safari16.4` (see `build.target` in
`vite.config.ts`). The decoder requires a named module worker with
`OffscreenCanvas`, `createImageBitmap` and WebAssembly. The worker route
allows `script-src 'self' 'wasm-unsafe-eval'`. If the worker name or ready
reply fails to identify this build, scanning stops before any image or
frame can be sent. A successful compilation does not establish device compatibility.
Check the browser and engine on each device. Apple permits
[alternative browser engines](https://developer.apple.com/support/alternative-browser-engines/)
in eligible iOS and iPadOS apps in the EU.

In practice that means:

- **Safari:** 16.4 or later is the build target.
- **Chromium (Chrome, Edge, Brave) and Firefox:** any release that supports
  the same JavaScript syntax and worker features as Safari 16.4. All
  Chromium and Firefox versions in the release test matrix (below) are far
  newer than this floor.

## Installation guidance

[Firefox web apps on Windows](https://support.mozilla.org/en-US/kb/web-apps-firefox-windows)
require a regular window and Firefox 143 or later from Mozilla, or 150 or
later from the Microsoft Store. Starting with Firefox 143 on Windows,
About lists both requirements because the browser string does not establish
the distribution. If the address bar has no web apps button, use the tab.
Firefox on macOS and Linux gets tab instructions.

[Safari on iPad can identify itself as a Mac](https://developer.apple.com/videos/play/wwdc2019/203/?time=176).
For a desktop Safari browser string, more than one reported touch point
suggests an iPad. This hint affects Home Screen instructions and Brave
camera help only. An installed window takes precedence over install steps.

## Camera and photo compatibility

The camera needs a secure context, permission and evidence of new video
frames. QRWarden uses cancellable video frame callbacks or polls playback
quality counters. If neither advances, scanning stops. Resizing the page
cannot extend a frozen preview's wait.

The file picker requests JPEG, PNG and WebP. What matters is the file the
browser actually supplies. A picker may filter or convert a photo before
the app receives it. QRWarden has no HEIC decoder. Try a screenshot or
export a supported format. Keep within 25 MB, 8,192 pixels per side and
16,777,216 pixels total. Even a small compressed file can exceed the pixel
limit. Crop around one code with a clear border if the scan times out or
misses a code. See the [physical picker checks](RELEASE_ACCEPTANCE.md#physical-photo-checks).

## JavaScript is required

QRWarden inspects QR codes entirely on the device. Decoding runs in a Web
Worker (WebAssembly), and all analysis of the decoded content runs as
JavaScript in the browser. QRWarden does not send the image or decoded
payload to a server or contact a decoded destination for analysis.
Older installations might still appear in the system share menu. See
[Sharing from another app](../PRIVACY.md#sharing-from-another-app).
Loading, updating or repairing application files can contact the app host.
Decoding has no server-side fallback.

## What happens on unsupported browsers

- **JavaScript disabled:** the page shows a static `<noscript>` notice in
  `index.html` explaining that QRWarden needs JavaScript and why. The notice
  is plain semantic HTML, so it stays readable even if the stylesheet does
  not load.
- **Startup does not finish.** If the HTML arrived but the app script
  is blocked or incompatible, the starter page offers **Reload app**.
  Reconnect and retry, then check the browser version.
- **Offline files missing.** An installed worker that cannot restore
  verified app files returns a recovery page. Reconnect and reload. If the
  browser has cleared the worker and site data, a cold offline launch
  can only show the browser’s own network error. Open QRWarden online
  again and wait for **Ready offline** in the window you plan to use.
- **Safari storage.** [WebKit describes a seven-day limit](https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/) on script-writable storage, including service worker registrations and caches. Count days of Safari use without interaction with the site. [Home Screen web apps](https://webkit.org/tracking-prevention/) have separate storage and are exempt from this particular Safari timer. Storage pressure, removal and manual clearing can still erase offline files. Check the actual installed window online before depending on it offline.
- **Private browsing.** Offline readiness applies to the open tab or
  installed instance. [Safari isolates private tabs](https://webkit.org/tracking-prevention/).
  Reloading the same private tab can work after going offline while a new
  tab needs a connection. QRWarden does not try to detect private mode.

## Release test matrix

The compile target is only a floor. Release verification requires the
six-platform matrix in `release/browser-matrix.json`, covering
Windows 11, macOS (current and previous), Android (current and previous),
iOS (current and previous), iPadOS (current and previous), and Ubuntu LTS,
including tab and installed modes where listed. Record exact build numbers when performing each release check.

Automated CI separately exercises the Chromium, Firefox, and WebKit revisions
locked in `release/playwright-runtime.json` inside its digest-pinned
`linux/amd64` Playwright image. The Android and iOS Playwright projects use
desktop engines to check layout and interactions. Native pickers, camera
hardware, memory pressure and installed behavior still need the physical
checks above.
