# Who owns a scan?

A scan can end before a browser API settles. Decide whether work is still
current at the point where it could change the screen, release a resource
or take an action. Keep the following lifetimes separate.

| Owner | Responsibility | When it ends |
| --- | --- | --- |
| `App.tsx` | Claim the input synchronously in `viewRef`. Preact renders the corresponding view. A handler from a retired view cannot act on a later one. | A new view object replaces it, even when the screen looks the same. |
| Native image picker | The connected input holds a place until change or cancel. Clear its value so the same image works twice. | A file returned during a foreground check keeps its place ahead of incoming shares until it is processed. Leaving the view or failing the release check discards the choice. |
| Image and camera controllers | Image requests own a generation and worker. A camera session owns its track, frame loop, matcher and pending device operations. Check ownership again after awaits. | Cancel work before replacing it. Stop late streams, close bitmaps and ignore stale callbacks. |
| Selection | The worker returns detections and the dimensions of the raster it read. A map uses the same order as the list. Neither receives a copy of the image. | The worker clears the raster after decoding. Leaving selection releases the map and the unchosen reports. A visible choice keeps the tab busy during updates. |
| `ReportStore` | Hold one active report by identity and generation. The same review can survive a visit to Privacy or About. | A replacement, dismissal, failed release check or non-persisted page exit drops it. |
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
the live report and any required confirmation.

A numbered choice must stay separate from permission to navigate, even
after the short repeat window expires. `selectedReport` resolves a list
or marker index in the same ordered entries and retains the number and
count alongside the selected report. It can only narrow an action from
direct opening to confirmation. The renderer and broker use that same
action policy. A choice alone adds no risk signal to the content. Neither
the map nor any neighboring report is kept on the active report.
Single-code inputs keep the analyzer's original policy.

## Follow the data

1. `src/image/policy.ts` limits intake to one supported file of at most
   25,000,000 bytes. A file drop cannot navigate away. Paste and drop
   need the same available image choice as the picker. System shares from older installations
   have a separate bounded queue and wait for a visible, unlocked home
   view with no pending picker. See [the sharing limits](../PRIVACY.md#sharing-from-another-app).
2. `src/decoder/workerClient.ts` separates worker startup from each
   decode deadline. `decoder-worker/` checks dimensions and format before
   allocating pixels. Files get at most two reads under one deadline.
   When more detail or a white background could help, the second pass
   redraws the file. For JPEGs and PNGs known to be opaque at full size,
   only a clean miss can retry the same buffer. The worker converts it to
   grayscale, skips nearly uniform images (less than eight levels of range)
   and centers one-sided tones around the reader’s fixed threshold. A
   detection ends this search, even for an unsupported symbol. The adapter
   validates the worker response before handing detections to the app.
   The camera matcher requires repeat observations.
3. `src/analyzer/` supplies the parsed fields, site context, signals,
   canonical target and action policy. `src/render/review.ts` can withhold
   a target that does not agree with its displayed summary. Never build
   a navigation target from a rendered label. A shortened original
   requires confirmation with the full target before opening.
   `reportText.ts` handles visible text and the separate redacted summary.
   A possible embedded
   address in a path, query value, fragment, message or card is a clue.
   Look for explicit HTTP(S) addresses within the input limit, without
   following them or recursively decoding their contents. The preview
   shows at most three hostnames on request. It cannot establish a
   redirect. Only the outer link can ever be the navigation target.
4. `src/action/` checks the live report and user activation at the
   action boundary. A confirmation is single use. An allowed web action
   opens the full canonical target in a separate browsing context with
   no opener or referrer. A successful copy means the browser accepted
   the write. QRWarden cannot revoke or clear the system clipboard.

## Backgrounding and release changes

On hide, suspend decoding, stop the camera, discard selection, remask
values and dismiss any confirmation. An interrupted file needs a retry.
An interrupted camera needs a user gesture to resume. A reviewed report
can remain in memory. Returning to a tab can require release verification
before actions become available.

The synchronous vote in `src/app/runtimeIdle.ts` covers the whole page,
including a chooser, pending share and unresolved clipboard write. A
sibling tab's deferred install must preserve the work that made this
tab busy. Waking the current worker can also cause a cache verification
notice in every tab. Lock actions while rechecking the release, preserving
the scan across overlapping checks. A controller change takes precedence.
A failed release check retires the report. Controls stay locked until the
release check succeeds or the page can offer a supported recovery.

Exercise these boundaries with the browser tests for ownership, decisions,
streams, first control and redeployment. Run them against a production
build. The development server skips service worker behavior.
