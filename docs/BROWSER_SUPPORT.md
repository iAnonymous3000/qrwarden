# Browser support

## Minimum supported engines

The Vite build target is `safari16.4` (see `build.target` in
`vite.config.ts`). The decoder also requires `OffscreenCanvas` in a
worker. A successful compilation does not establish device compatibility.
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

The decoder also requires WebAssembly (the worker route is served with
`script-src 'self' 'wasm-unsafe-eval'`); every engine at or above the floor
supports it.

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
`linux/amd64` Playwright image. The Android and iOS Playwright projects are
desktop-engine emulations for responsive and interaction regressions; they do
not replace the physical-platform release matrix above.
