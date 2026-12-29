# Privacy

> Use the camera or **Choose an image** to inspect a code locally. Skip the [system share menu](#sharing-from-another-app) if an older installation still appears there.

The [development site](#network-traffic) and [canonical service](#canonical-service) have separate hosting arrangements. The canonical service has not launched. Its operator must confirm and publish the pending details before launch.

QRWarden decodes QR codes, classifies payloads, parses eligible URLs, and creates reports on the device. The app has no account, analytics, telemetry, advertising, crash reporter, URL collection, reputation service, or backend. It does not fetch a decoded destination, favicon, preview, DNS answer, redirect, certificate, or blocklist result during inspection.

Decoded images, frames, bytes, text, filenames, reports, and destinations are held only in bounded in-memory work. QRWarden does not intentionally put them in application storage, service-worker caches, history, logs, error reports, or URLs. Sensitive values are masked after lifecycle changes. JavaScript cannot guarantee cryptographic erasure from browser memory.

Camera capture, file selection, clipboard paste and drag and drop pass images directly to local processing. QRWarden never sends the image or QR contents to a server for analysis.

When there are several codes, the chooser draws a map from their positions. It does not display the original image or the code patterns. A screenshot can still reveal positions, code types and website hostnames. The live camera view and any details you reveal are visible to someone watching or recording your screen.

QRWarden hides personal details such as email recipients, subjects, message bodies and precise coordinates until you reveal them. Returning after the app is hidden masks them again. A completed result can stay in memory while a release check is retried. Its actions remain locked during that check. Choosing one code discards the other choices. A site name can still identify a person. Review the redacted summary before sharing it.

The interface is in English. QRWarden does not read or store your language preferences. Decoded text keeps its original language.

QRWarden may store one device-local appearance preference, `light` or `dark`, in browser storage after the user changes the theme. That preference contains no scan contents or report data, and clearing site data removes it.

Separately, the service worker caches application files, including the local license notices, for verified offline use, and a short-lived release identifier may be held in session storage while an update activates. Neither storage path contains decoded images, payloads, reports, or destinations.

QRWarden checks offline files when opening or reloading an installed copy and when preparing an update after the open tabs report they are ready. If a file is missing or differs from the version being checked, QRWarden can request that version's application files from the same host. Repair requests use fixed paths from the build manifest and omit referrers. They never include the page's query string or your scan. If the decoder disappears during a scan, QRWarden offers a reload instead of downloading a replacement during inspection.

## Sharing from another app

The current manifest does not register QRWarden in the system share menu. The browser can [update an installed manifest later](https://web.dev/articles/manifest-updates) than it updates the app itself. An older installation might still be offered as a share target. Open QRWarden and choose the image directly.

The legacy reader is limited to the original `qrwarden.pages.dev` origin and a loopback test server. On a different public origin, a controlling QRWarden service worker answers the old path locally with an empty response and skips the image. No share is offered to the page.

On those older installations, the [Web Share Target API](https://developer.chrome.com/docs/capabilities/web-apis/web-share-target) delivers an image as a multipart POST to `/share-target`. A website can submit the same kind of form. The current service worker rejects requests that identify another web origin. For an admitted request, it parses the bounded body locally and hands the file to the page in memory. A short-lived random token pairs the share with its page. The token contains no scan data. The app neither caches the file nor retries a rejected share over the network.

The browser may leave out sender information. Only choose **Read shared image** if you just sent one. **Discard image** returns to the scanner without decoding it. An out-of-date copy might lack this prompt.

If a browser sends this POST without a working service worker to intercept it, the app host may receive the image and filename, even if the host rejects the request. Use **Choose an image** for private images. Installing the app alone cannot guarantee interception.

## Network traffic

The public development build at `qrwarden.pages.dev` uses Cloudflare Pages. The project’s policy requires Cloudflare Access on separate preview hostnames. A preview sign-in sends authentication information to Cloudflare before the app loads. The public root does not require preview sign-in. This source describes changes that may precede the build currently served.

Opening or updating QRWarden requires ordinary HTTPS requests to the application host. The browser, network operator, host, and hosting provider may therefore observe normal connection metadata such as IP address, time, user agent, requested application assets, and transport/security information. Static hosting does not prevent that ordinary request metadata from reaching the host. It is distinct from decoded QR content, and application code does not add scan content to asset requests. The intended canonical deployment uses static assets only and does not give application code a server-side write path.

On December 27, 2026 (UTC), the public development site returned `NEL` and `Report-To` headers asking compatible browsers to send [network error reports](https://developers.cloudflare.com/network-error-logging/) to Cloudflare. The observed policy selected no successful requests (`success_fraction: 0`) and all eligible failures. It omitted `failure_fraction`, whose [default is 1](https://www.w3.org/TR/network-error-logging/). Reports can include the requested URL and details about a failure. QRWarden does not put scan contents in app URLs. Browser support and settings determine whether a report is actually sent. The signed deployment policy prohibits these reporting headers.

After **Ready offline**, core scanning can work with no network connection while the browser keeps the app files. QRWarden limits explicit update requests to one per hour per open document during idle checks. Each window has its own lifetime. The browser can independently check for updates in the background. Local checks of installed files and waiting releases continue. None of these app-file requests include scan contents.

## Explicit actions

Copying a field sends its displayed text to the operating-system clipboard. Special characters stay in their visible escaped form. Incomplete fields cannot be copied individually. The redacted summary omits sensitive values and replaces URL details such as path segments and query values with descriptions. Previewing a summary displays the text locally without writing to the clipboard. A web summary separates the protocol from the address and writes dots between labels as `[.]` to reduce automatic links. Other apps decide how to handle pasted text. Domain names and other context may still be identifying. The OS or a configured cloud clipboard may synchronize it outside QRWarden's control.

An app clipboard write requires a deliberate action. QRWarden allows one outstanding write per page. If another copy is still pending, wait for it to finish and choose Copy again. A previously requested write may finish after you leave a report. Other tabs and applications can also change the system clipboard. Check the pasted value before sending it.

Only eligible HTTP(S) links offer **Review link…**. This step displays the complete destination on your screen, including any private details, without visiting the site. You can cancel. Only a separate **Open link** action hands the address to the browser or another app, which can send information to the site and follow redirects. QRWarden requests a new browsing context with no opener and no referrer. Your browser or another app may keep the opened address in its history or sync it to another device. Clearing a QRWarden result cannot erase those records. Device settings, other apps and network intermediaries can affect how the link opens.

## Canonical service

| Disclosure | Details |
| --- | --- |
| Effective date | Pending |
| Responsible operator or controller | Pending |
| Hosting provider | Pending |
| Request metadata handling and retention | Pending |
| Privacy rights and requests | Pending |
| Privacy contact | Pending |

## Boundaries

This policy makes no promise about malicious or privileged browser extensions, a compromised browser/operating system/device, screenshots or screen recording, camera firmware, accessibility services, clipboard managers, backups, network infrastructure, or destinations a user explicitly opens. Self-hosted or modified builds have their own operator and privacy posture; their operators must publish truthful hosting-metadata and contact information rather than adopting unset canonical-deployment claims.
