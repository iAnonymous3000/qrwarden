# Who owns a scan?

A scan can end before a browser API settles. Decide whether work is still
current at the point where it could change the screen, release a resource
or take an action. Timers below bound individual waits. A browser can
delay timers or finish a native operation after the app has given up.

| Owner | Responsibility | When it ends |
| --- | --- | --- |
| `App.tsx` | Claim the input synchronously in `viewRef`. Preact renders the corresponding view. A handler from a retired view cannot act on a later one. | A new view object replaces it, even when the screen looks the same. |
| Native image picker | The connected input holds a place until change or cancel. Clear its value so the same image works twice. | A file returned during a foreground check keeps its place ahead of incoming shares until it is processed. Leaving the view or failing the release check discards the choice. |
| Image and camera controllers | Image requests own a generation and worker. A camera session owns its track, frame loop, matcher and pending device operations. Check ownership again after awaits. | Cancel work before replacing it. Stop late streams, close bitmaps and ignore stale callbacks. |
| Selection | The worker returns detections and the dimensions of the raster it read. A map uses the same order as the list. Neither receives a copy of the image. | The worker clears the raster after decoding. Leaving selection releases the map and the unchosen reports. Returning after backgrounding the chooser explains that the choices were cleared. A visible choice keeps the tab busy during updates. |
| `ReportStore` | Hold one active report by identity and generation. The same review can survive a visit to Privacy or About. | A replacement, dismissal, confirmed incompatible release or non-persisted page exit drops it. Inconclusive checks keep a masked result locked until recovery or explicit clearing. |
| Action controllers | Bind a confirmation to one review. Associate a clipboard receipt with the initiating work, report and field. | Leaving the review ends the interaction. A browser write already in progress can still finish. Block overlapping writes within this page and require a new tap to retry. |

## Repeated input

A second trusted click can arrive at a new control under the same finger.
The app records only the last pointer location, event time and whether
the view, dialog or link action has finished. Across that boundary it
groups rapid repeats within 24 CSS pixels and 500 ms. This is a design
tradeoff. A fast, deliberate second action in that small area can require
a pause. It never schedules an action for later. Cancel and Scan again
remain available, a file choice or keyboard action starts a fresh
interaction, and Reveal can immediately toggle back to Mask. The guard
does not authorize actions. The brokers still check trusted activation,
the live report and, for navigation, a single-use confirmation.

A numbered choice must stay separate from permission to navigate, even
after the short repeat window expires. `selectedReport` resolves a list
or marker index in the same ordered entries. When two canonical URLs
have the same hostname but differ, the chooser says so without showing
paths or values. The review, dialog and summary keep the number, count
and coarse position, including row and column for repeated areas. The
selected report carries no coordinates. The renderer and broker require
full-address review for every eligible web link, regardless of how many
codes were detected. A choice alone adds no risk signal to the content. Neither
the map nor any neighboring report is kept on the active report.

## Follow the data

1. `src/image/policy.ts` limits intake to one JPEG, PNG or WebP of at
   most 25,000,000 bytes. The worker accepts only those media types
   or an empty label. It identifies the format from the bytes and checks
   8,192 pixels per side and 16,777,216 total pixels before rasterization.
   A unique, correctly typed JPEG orientation tag
   of zero counts as upright. PNG and WebP require 1–8 for a declared
   orientation. PNG allows one `eXIf` chunk before image data. When WebP
   declares EXIF in `VP8X`, QRWarden requires exactly one EXIF chunk,
   even if it falls outside the initial header read. After validation,
   give the browser decoder the verified media type, even for a renamed
   file. Normalize reserved bits and bytes of the WebP extended header
   only on that private input. PNG or WebP trailing data and ambiguous
   orientation still require a fresh export.
   A file drop cannot navigate away. Paste and drop
   need the same available image choice as the picker. [Shares from older
   installations](#shares-from-older-installations) have a separate queue.
2. `src/decoder/workerClient.ts` allows 45 seconds for reader startup.
   A silent startup stops the reader before sending a file. Camera decodes,
   smoke tests and the initial image read each get 5 seconds.
   The document names the worker
   with the release ID and a digest of decoder inputs. The worker checks
   that name before loading the reader or accepting jobs. The client
   checks the identity in the ready reply before sending a file or frame.
   Missing or mismatched identities stop the reader even during first
   install. This compatibility check is separate from file verification.

   Files get at most two reads. When a timely first pass finds a code
   without overflow and a second raster is needed, the worker sends
   `checking-image` with just the job ID and epoch. The worker and page
   each allow up to 5 seconds from that point, capped at 8 seconds total
   from the start of the job. A miss cannot extend the deadline. A late,
   repeated or stale message cannot buy more time. A timeout never exposes
   an unconfirmed first result. Retry with a crop around one code.

   When more detail or a white background could help, the second pass
   redraws the file even if the first pass found a code. Opaque images
   start at a maximum edge of 2,048 pixels. When transparency is possible,
   both black and white backgrounds get the full 4,096-pixel edge limit
   so small light modules have the same chance as dark ones. The worker maps
   the first coordinates to the second raster. A unique overlap of at
   least 60% intersection over union of the detected quadrilaterals
   counts as one position. Conflicting readings or ambiguous matches
   require a new image. The limit of eight applies across both reads,
   before unsupported symbols are filtered.
   For JPEGs, opaque PNGs and validated lossy WebP images without alpha at full size,
   only a clean miss can retry the same buffer. The worker converts it to
   grayscale, skips nearly uniform images (less than eight levels of range)
   and centers one-sided tones around the reader’s fixed threshold. A
   detection ends this search, even for an unsupported symbol. The adapter
   validates the worker response before handing detections to the app.
   The [camera matcher](#camera-observations) requires repeat observations.

   Without ECI, QR byte and Kanji segments can yield identical raw bytes.
   A confirmed Kanji reading requires strict Shift JIS decoding of every
   pair and any surrounding ASCII, plus exact agreement with the reader.
   Only byte-derived text reaches a report. Without an ECI marker,
   confirmed or possible Shift JIS readings remain inspect-only. When a
   possible Kanji pair is present and neither whole reading agrees, the
   report offers raw bytes. With ECI 20, unambiguous addresses can reach
   confirmation. QRWarden refuses disputed punctuation and control bytes,
   Windows extensions and private-use mappings. The [web decoder](https://encoding.spec.whatwg.org/#shift_jis-decoder)
   can otherwise produce a different path from another Shift JIS reader.
   Image and camera reviews warn that other codes may have been missed.
   A single camera result retains its approximate position in the accepted
   frame. Review and confirmation use the same position label.
3. `src/analyzer/` supplies the parsed fields, site context, signals,
   canonical target and action policy. `src/render/review.ts` can withhold
   a target that does not agree with its displayed summary. Never build
   a navigation target from a rendered label. A shortened original gets
   a specific warning even though every eligible link requires confirmation.
   `reportText.ts` handles visible text and the separate redacted summary.
   An explicit HTTP(S) address in a path, query name or value, fragment,
   note, message body or card is a clue. Use the parser's decoded values
   for supported fields and link properties. Keep credentials, unparsed
   personal data and unsupported fields out of the search. Never follow
   a link or recursively decode its contents. The preview shows at most
   three hostnames on request within the input limit. When a possible
   address has an ambiguous or unsuitable hostname, the warning remains
   without naming that host. It cannot establish a redirect.
   Only the outer link can ever be the navigation target.
4. `src/action/` checks the live report and user activation at the
   action boundary. The event that requested the dialog cannot also open
   the link. A confirmation is tied to the current report and canonical
   address and can be used only once. An allowed web action
   opens the full canonical target in a separate browsing context with
   no opener or referrer. A successful copy means the browser accepted
   the write. QRWarden cannot revoke or clear the system clipboard.

## Camera observations

`src/camera/controller.ts` requests video only, preferring the rear camera
at 1920 × 1080. It targets six samples per second with one decode in flight.

| Stage | Wait and recovery |
| --- | --- |
| Start | Allow 30 seconds for `getUserMedia`, 10 for `play()`, 10 for dimensions and 5 for a one-pixel capture probe. An ended track interrupts startup. A failed switch retries the previous camera once if its ID is known. |
| Controls | Device enumeration runs separately for up to 5 seconds. Each torch or zoom adjustment gets 5 seconds. Read back settings even after a late success on the same track. Zoom keeps only the latest pending value. |
| Sample | After reader startup, allow 5 seconds each for a fresh presentation, bitmap capture and decode. A stalled preview or ended track stops the camera. Capture or decode failure reports a stopped reader. |

`presentation.ts` requires an advancing `presentedFrames` count. Without
cancellable video frame callbacks it polls total video frames minus dropped
frames. Without either source of evidence the camera stops. Paused and
muted previews cannot qualify. Mute, resize, orientation or device changes
and adjustments discard the previous match. A resize while waiting for
the next presentation keeps that wait's original deadline. Repeated resize
events cannot keep a frozen preview alive. Only a new stream starts a
fresh frame count.

Camera inputs are capped at 8,192 pixels per axis and 25 million pixels total,
captures at 2,048 pixels per axis. `matcher.ts` requires two consecutive
samples of equal dimensions with a unique pairing of all 1–8 detections.
Fingerprints and interpretations must agree, including text and encoding
or the reason a result is binary or unsupported. Centers may move by up
to 12% of the shorter edge. A miss clears the candidate. A mismatch
starts again with the latest sample. Overflow stops immediately.

## Shares from older installations

The current manifest omits the system share target. The worker accepts legacy forms only on `https://qrwarden.pages.dev` and the HTTP loopback test server on `127.0.0.1`. A controlled request to that exact path on a new public origin gets an empty, non-cacheable 410 without a body read, redirect or network request. Its page ignores share messages, skips token pulls and clears recognized markers. Keeping one build preserves the verified bytes across hosts.

**Retirement target — 2027-06-30 UTC.** Review older Android installations on that date or before the first domain migration, whichever comes first. Publish the end of support and direct users to **Choose an image**. Test an old installed manifest offline and online, remove the legacy parser, token queue and prompts together, and retain the local rejection while any old manifest could send a file. Until clients update, earlier copies may still process shares. This is a reviewed removal, independent of the device clock. A legacy POST
[can reach the host](../PRIVACY.md#sharing-from-another-app) without interception.

- Before admission, reject evidence of a foreign origin from `Origin`,
  `Sec-Fetch-Site` or a web referrer. A missing or opaque origin is
  inconclusive. Any web form may be the sender.
- The worker admits up to four concurrent shares across parsing and delivery,
  including parked payloads. Excess requests get a busy redirect. Multipart
  parsing allows 10 seconds and the file limit plus 64 KiB of overhead.
- Each admitted redirect carries a random single-use token. The worker
  tries the resulting client ID up to 20 times at 250 ms intervals, then
  falls back to a matching token pull. Parked payloads and early pulls
  expire after 120 seconds each, enforced by timers and checks on access.
  Worker termination can lose them sooner.
- `src/sw/shareDelivery.ts` waits up to 20 seconds for one matching-release
  delivery on a token redirect. It retries an unposted pull on controller
  change and tries to clear the URL marker after posting or settling.
  Timeout reports an unreadable share and ignores late replies.
- App buffers four deliveries plus one combined busy notice. Intake waits
  for a visible, unlocked home view and gives the picker priority. The
  receiving page asks before decoding, without showing the filename or
  pixels. Discarding it ends that delivery. Reading requires a trusted
  action on the current prompt.

## Backgrounding and startup

Hiding the page stops decoding and the camera, discards selection, remasks
values and dismisses confirmation. A report can remain in memory. Retry
interrupted files or resume the camera with a gesture. Returning to a tab
can require another release check.

The HTML retry link to `/` survives a missing startup module. On `/` or
`/index.html`, `src/main.tsx` mounts the locked production interface,
starts share delivery and retires that fallback before checking the release.
The development server skips the service worker gate. During verification,
the home controls say **Getting ready…**. A tap there cannot schedule
a permission request or open a chooser later. A file already returned
by a picker waits for a matching release. Opening Privacy or About during
an unfinished scan or choice asks before discarding it.

| Check in `src/sw/client.ts` | Outcome |
| --- | --- |
| Registration and release | Lookup and registration get 10 seconds each. Parallel state queries get 2 seconds per worker. Missing active or controller replies get up to three attempts with 500 ms between attempts. A waiting worker's reply is optional. An unverified controller blocks scanning. An uncontrolled page can continue with incomplete offline setup. |
| First install | Scanning can start during the 30-second activation wait. A timeout leaves offline setup incomplete. Even a late first claim locks actions and preserves the local scan while the release is checked. A mismatch or subsequent controller change can discard it. If activation is observed without a claim, the fallback reload waits for idle, checking every 500 ms. |
| Offline readiness | A matching existing release can scan during a pending cache check, retried after 2 seconds, or with incomplete files. **Ready offline** requires verified files and a decoder smoke test even with a waiting update. A reader failure locks actions. A retained result gets one automatic reader retry. If rechecking remains inconclusive, offer **Check again** and **Clear result**. A proven incompatible release or reader still invalidates the result. A locked report remains busy and the user can clear it to allow an update. |

## Updating across tabs

`src/app/runtimeIdle.ts` requires the home view with no report, confirmation,
picker, image work, camera, camera task, clipboard write or queued share.
`main.tsx` counts a pending share as busy even after posting a pull.
Explicit online update polls are limited to once per hour per document.
Local checks for a waiting release continue independently.

1. The waiting worker sends `PREPARE_UPDATE` to every same-origin shell
   window, including uncontrolled ones. Each voting round allows 5 seconds.
   `BUSY` vetoes the update. Idle tabs lock before replying `READY` and
   hold a 60-second lease tied to the release and transaction nonce.
   An unanswered start or join triggers a state check after 2 seconds.
2. After unanimous readiness the worker verifies or repairs its files.
   It repeats the vote if the window set changes and aborts if it changes
   again. A deferral releases leases. The busy tab keeps its scan across
   the resulting recheck, same-controller cache notices and bounded query
   retries. A later controller change or terminal verification failure
   takes precedence.
3. Once `skipWaiting()` resolves, commit notifications are best effort.
   Receiving one caps the remaining wait at 30 seconds. Controller
   changes and lease timers drive recovery. If a failed update disappeared
   or was replaced, the client checks the live release again before
   unlocking. An unresolved expired lease keeps **Reload app** available.

Silence never counts as consent, even for an urgent fix. After a deferral,
finish any reviews and retry. If a window cannot answer, close all tabs
and installed windows for that origin, then reopen online. See the
[emergency procedure](DEPLOY_CLOUDFLARE.md#urgent-updates).

## Reload and rollback

Before an automatic reload the client records the expected serving release
in session storage. If it cannot write the marker it offers manual recovery.
After reload the document, active worker and controller must match the
marker, and both cache and reader checks must pass before scanning. A
mismatched marker is removed so a later check can recover.

On controlled root navigations and during update preparation, cache repair
gets 20 seconds. It fetches only pinned manifest paths. A missing decoder
asset during a scan reports cache loss without a network repair. If root
repair fails, the worker can still serve the shell when its HTML, scripts,
styles and WebAssembly verify. Otherwise it returns a script-free 503 page
with a retry link to `/`.

Cache cleanup preserves the current and configured previous cache. It
checks for a stable set of shell windows running the current release before
deleting older caches. Restoring the host cannot recall an installed worker.
If a faulty worker reached clients, follow the [rollback procedure](DEPLOY_CLOUDFLARE.md#repeat-release-rollback)
and ship a corrective release.

Exercise these boundaries against a production build with the browser
tests for ownership, decisions, streams, first control, cache recovery
and redeployment.
